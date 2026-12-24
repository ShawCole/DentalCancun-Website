import { NextRequest, NextResponse } from "next/server";
import { changeMail } from "@/lib/agenda/mailtext";
import { formatWhen, getRules } from "@/lib/agenda/slots";
import { CITA_ESTADOS } from "@/lib/crm";
import { panelUser } from "@/lib/server/auth";
import { FieldValue } from "@/lib/server/firebaseAdmin";
import { calendarConfigured, createEvent, deleteEvent, patchEvent } from "@/lib/server/google";
import { saveVisit } from "@/lib/server/followupsServer";
import { sendMail } from "@/lib/server/mail";
import { todayCancun } from "@/lib/followups";
import { Appointment, deleteAppointment, getAppointment, personKey, updateAppointment } from "@/lib/server/records";

export const dynamic = "force-dynamic";

/**
 * Edit, confirm, cancel or delete an appointment from the admin panel.
 * Only panel users (admin or staff) can call it. It keeps Google Calendar in step.
 */
const clean = (v: unknown, max = 200) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const tipoEs = (t: Appointment["tipo"]) => (t === "virtual" ? "Videollamada" : "Valoración en clínica");

function eventOf(a: Appointment) {
    const details = [
        `Tipo: ${tipoEs(a.tipo)}`,
        `Nombre: ${a.nombre}`,
        `WhatsApp: ${a.whatsapp}`,
        `Correo: ${a.correo}`,
        `País: ${a.pais}`,
        `Idioma: ${String(a.idioma || "").toUpperCase()}`,
        `Notas: ${a.notas || ""}`,
        `Estado: ${a.estado}`,
    ].join("\n");
    return {
        summary: `[${tipoEs(a.tipo)} · ${a.estado}] ${a.nombre}`,
        description: details,
        start: new Date(a.start),
        end: new Date(a.end),
        colorId: a.estado === "confirmada" ? "10" : a.tipo === "virtual" ? "7" : "6",
    };
}

export async function POST(req: NextRequest) {
    const user = await panelUser(req.headers.get("authorization"), ["admin", "staff"]);
    if (!user) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });

    const p = await req.json().catch(() => ({}));
    const a = await getAppointment(String(p.id || ""));
    if (!a) return NextResponse.json({ ok: false, error: "not_found" }, { status: 404 });
    const notify = p.notify === true;
    const calendar = calendarConfigured();
    let mailed = false;

    // ---- Delete: removes the record and its calendar event.
    if (p.action === "delete") {
        if (a.eventId && calendar) await deleteEvent(a.eventId).catch((e) => console.error("[admin agenda] delete event", e));
        await deleteAppointment(a.id);
        if (notify && a.estado !== "cancelada" && a.start > Date.now()) {
            mailed = await sendMail({ to: a.correo, ...changeMail({ lang: a.idioma, nombre: a.nombre, action: "cancel", when: formatWhen(a.start, a.idioma) }) }).catch(() => false);
        }
        return NextResponse.json({ ok: true, mailed });
    }

    if (p.action !== "update") return NextResponse.json({ ok: false, error: "action" }, { status: 400 });

    // ---- Update: only the fields that were sent.
    const c = (p.changes || {}) as Record<string, unknown>;
    const data: Record<string, unknown> = {};
    if (c.nombre !== undefined) {
        const v = clean(c.nombre, 120);
        if (!v) return NextResponse.json({ ok: false, error: "nombre" }, { status: 422 });
        data.nombre = v;
    }
    if (c.correo !== undefined) {
        const v = clean(c.correo, 160);
        if (!/^\S+@\S+\.\S+$/.test(v)) return NextResponse.json({ ok: false, error: "correo" }, { status: 422 });
        data.correo = v;
    }
    if (c.whatsapp !== undefined) {
        const v = clean(c.whatsapp, 40);
        if (v.replace(/\D/g, "").length < 8) return NextResponse.json({ ok: false, error: "whatsapp" }, { status: 422 });
        data.whatsapp = v;
    }
    if (c.pais !== undefined) data.pais = clean(c.pais, 80);
    if (c.notas !== undefined) data.notas = clean(c.notas, 1000);
    if (c.estado !== undefined) {
        if (!(CITA_ESTADOS as readonly string[]).includes(String(c.estado))) return NextResponse.json({ ok: false, error: "estado" }, { status: 422 });
        data.estado = String(c.estado);
    }
    let moved = false;
    if (c.start !== undefined) {
        const ts = Number(c.start);
        if (!Number.isFinite(ts) || ts < 946684800000) return NextResponse.json({ ok: false, error: "fecha" }, { status: 422 });
        if (ts !== a.start) {
            const rules = await getRules();
            data.start = ts;
            data.end = ts + rules.minutes[a.tipo] * 60_000;
            data.reminderSent = false;
            if (data.estado === undefined && a.estado !== "cancelada") data.estado = "reprogramada";
            moved = true;
        }
    }
    if (data.whatsapp !== undefined || data.correo !== undefined) {
        data.key = personKey(String(data.whatsapp ?? a.whatsapp), String(data.correo ?? a.correo));
    }

    const next = { ...a, ...data } as Appointment;
    const canceled = next.estado === "cancelada";

    // Keep Google Calendar in step.
    if (calendar) {
        try {
            if (canceled) {
                if (a.eventId) await deleteEvent(a.eventId).catch((e) => console.error("[admin agenda] delete event", e));
                data.eventId = FieldValue.delete();
            } else if (a.eventId) {
                try {
                    await patchEvent(a.eventId, eventOf(next));
                } catch (e) {
                    // The event was removed by hand in Google Calendar: create it again.
                    if (/Calendar (404|410)/.test(String(e instanceof Error ? e.message : e))) {
                        data.eventId = (await createEvent(eventOf(next)))?.id;
                    } else throw e;
                }
            } else {
                data.eventId = (await createEvent(eventOf(next)))?.id;
            }
        } catch (e) {
            console.error("[admin agenda] calendar", e);
            return NextResponse.json({ ok: false, error: "calendar" }, { status: 503 });
        }
    }

    await updateAppointment(a.id, data);

    // A visit that took place starts the 6, 9 and 12 month follow-ups.
    let followups = false;
    if (next.estado === "asistió" && a.estado !== "asistió") {
        const day = new Date(next.start - 5 * 3600_000).toISOString().slice(0, 10);
        const today = todayCancun();
        followups = await saveVisit({ nombre: next.nombre, whatsapp: next.whatsapp, correo: next.correo, pais: next.pais, idioma: next.idioma }, day > today ? today : day).catch((e) => {
            console.error("[admin agenda] follow-ups", e);
            return false;
        });
    }

    if (notify && a.correo) {
        const becameCanceled = canceled && a.estado !== "cancelada";
        if (becameCanceled || moved) {
            mailed = await sendMail({
                to: String(data.correo ?? a.correo),
                ...changeMail({ lang: a.idioma, nombre: next.nombre, action: becameCanceled ? "cancel" : "reschedule", when: formatWhen(next.start, a.idioma) }),
            }).catch(() => false);
        }
    }
    return NextResponse.json({ ok: true, mailed, followups });
}
