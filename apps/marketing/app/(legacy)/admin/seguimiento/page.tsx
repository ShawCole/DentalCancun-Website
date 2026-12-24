"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { arrayUnion, collection, deleteField, doc, getDocs, limit, orderBy, query, setDoc, where } from "firebase/firestore";
import { currentEmail, requireDb } from "@/lib/settings/client";
import { addDays, daysBetween, dueLabel, type Follow, followMessage, followTitle, langOf, mailLink, nextDue, todayCancun, waLink } from "@/lib/followups";
import { Badge, btn, btnGhost, btnPrimary, card, input, Notice, PageHeader } from "@/components/admin/ui";

/*
 * Follow-up center: who to contact today (6, 9 and 12 months after a visit,
 * or a reactivation), with the message ready in Spanish or English.
 */
interface Profile { nombre?: string; whatsapp?: string; correo?: string; pais?: string; idioma?: string }
interface CrmDoc { id: string; profile?: Profile; followups?: Follow[]; nextDue?: string; next?: string; lastVisit?: string; interes?: string; lastContactAt?: number }
interface Row { key: string; doc: CrmDoc; follow: Follow | null; due: string }
interface Cita { id: string; nombre: string; start: number; estado: string; tipo: "virtual" | "clinica" }

const hour = (ts: number) => new Intl.DateTimeFormat("es-MX", { timeZone: "America/Cancun", hour: "numeric", minute: "2-digit" }).format(new Date(ts));
const fmtDay = (d?: string) => (d ? new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`)) : "—");

export default function Seguimiento() {
    const today = todayCancun();
    const [docs, setDocs] = useState<CrmDoc[] | null>(null);
    const [recent, setRecent] = useState<CrmDoc[]>([]);
    const [citas, setCitas] = useState<Cita[]>([]);
    const [tab, setTab] = useState<"hoy" | "proximos" | "hechos">("hoy");
    const [q, setQ] = useState("");
    const [error, setError] = useState("");
    const [ok, setOk] = useState("");
    const [tick, setTick] = useState(0);
    const reload = useCallback(() => setTick((t) => t + 1), []);

    useEffect(() => {
        (async () => {
            try {
                const db = requireDb();
                const limitDay = addDays(today, 30);
                const dayStart = Date.parse(`${today}T00:00:00-05:00`);
                const [a, b, c, d] = await Promise.all([
                    getDocs(query(collection(db, "crm"), where("nextDue", "<=", limitDay), orderBy("nextDue", "asc"), limit(500))),
                    getDocs(query(collection(db, "crm"), where("next", "<=", limitDay), orderBy("next", "asc"), limit(200))),
                    getDocs(query(collection(db, "crm"), where("lastContactAt", ">=", Date.now() - 30 * 86_400_000), orderBy("lastContactAt", "desc"), limit(100))),
                    getDocs(query(collection(db, "appointments"), where("start", ">=", dayStart), orderBy("start", "asc"), limit(200))),
                ]);
                const map = new Map<string, CrmDoc>();
                for (const s of [...a.docs, ...b.docs]) map.set(s.id, { id: s.id, ...(s.data() as Omit<CrmDoc, "id">) });
                setDocs([...map.values()]);
                setRecent(c.docs.map((s) => ({ id: s.id, ...(s.data() as Omit<CrmDoc, "id">) })));
                setCitas(d.docs.map((s) => ({ id: s.id, ...(s.data() as Omit<Cita, "id">) })));
            } catch (e) {
                setError(e instanceof Error ? e.message : "No se pudo cargar.");
                setDocs([]);
            }
        })();
    }, [tick, today]);

    // One row per pending follow-up (and one per manual "next follow-up" date from the patient card).
    const rows = useMemo(() => {
        const out: Row[] = [];
        for (const d of docs || []) {
            for (const f of d.followups || []) if (f.status === "pendiente" && f.due <= addDays(today, 30)) out.push({ key: d.id, doc: d, follow: f, due: f.due });
            if (d.next && d.next <= addDays(today, 30)) out.push({ key: d.id, doc: d, follow: null, due: d.next });
        }
        return out.sort((x, y) => x.due.localeCompare(y.due));
    }, [docs, today]);

    const match = useCallback((r: { doc: CrmDoc }) => {
        const s = q.trim().toLowerCase();
        const p = r.doc.profile || {};
        return !s || [p.nombre, p.whatsapp, p.correo, p.pais, r.doc.interes].join(" ").toLowerCase().includes(s);
    }, [q]);

    const dueNow = rows.filter((r) => r.due <= today && match(r));
    const soon = rows.filter((r) => r.due > today && match(r));
    const done = recent.filter((d) => match({ doc: d }));
    const todays = citas.filter((c) => c.start < Date.parse(`${addDays(today, 1)}T00:00:00-05:00`) && c.estado !== "cancelada");
    const toConfirm = citas.filter((c) => c.estado === "por confirmar").length;

    async function write(r: Row, followups: Follow[] | null, note: string, extra: Record<string, unknown> = {}) {
        setError("");
        setOk("");
        try {
            const by = currentEmail();
            const payload: Record<string, unknown> = { updatedAt: Date.now(), updatedBy: by, lastContactAt: Date.now(), notes: arrayUnion({ text: note, by, at: Date.now() }), ...extra };
            if (r.doc.profile && !r.doc.profile.nombre) delete payload.profile;
            if (followups) {
                payload.followups = followups;
                const n = nextDue(followups);
                payload.nextDue = n ?? deleteField();
            }
            await setDoc(doc(requireDb(), "crm", r.key), payload, { merge: true });
            setOk(note);
            reload();
        } catch (e) {
            setError(e instanceof Error ? e.message : "No se pudo guardar.");
        }
    }

    function outcome(r: Row, kind: "contactado" | "interesado" | "sin respuesta" | "omitido" | { postpone: number }) {
        const name = r.doc.profile?.nombre || "El paciente";
        const by = currentEmail();
        if (!r.follow) {
            // Manual date from the patient card.
            const extra: Record<string, unknown> = typeof kind === "object" ? { next: addDays(today, kind.postpone) } : { next: deleteField() };
            return write(r, null, `${name}: ${typeof kind === "object" ? "seguimiento pospuesto" : `seguimiento ${kind}`}.`, extra);
        }
        const list = (r.doc.followups || []).map((f) => ({ ...f }));
        const f = list.find((x) => x.id === r.follow!.id);
        if (!f) return;
        const title = followTitle(f.months);
        if (typeof kind === "object") {
            f.due = addDays(today, kind.postpone);
            return write(r, list, `${name}: seguimiento de ${title} pospuesto al ${fmtDay(f.due)}.`);
        }
        if (kind === "sin respuesta") {
            f.intentos = (f.intentos || 0) + 1;
            if (f.intentos >= 3) {
                f.status = "sin respuesta";
                f.doneAt = Date.now();
                f.by = by;
                return write(r, list, `${name}: seguimiento de ${title} sin respuesta tras 3 intentos.`);
            }
            f.due = addDays(today, 7);
            return write(r, list, `${name}: sin respuesta (intento ${f.intentos} de 3). Se vuelve a intentar el ${fmtDay(f.due)}.`);
        }
        f.status = kind;
        f.doneAt = Date.now();
        f.by = by;
        const text = kind === "contactado" ? `${name}: seguimiento de ${title} contactado.` : kind === "interesado" ? `${name}: quiere agendar (seguimiento de ${title}).` : `${name}: seguimiento de ${title} omitido.`;
        return write(r, list, text, kind === "interesado" ? { stage: "contactado" } : {});
    }

    const list = tab === "hoy" ? dueNow : tab === "proximos" ? soon : [];
    const needle = { hoy: dueNow.length, proximos: soon.length, hechos: done.length };

    return (
        <div className="flex max-w-6xl flex-col gap-6">
            <PageHeader kicker="Operación" title="Seguimiento de pacientes">
                <Link href="/admin/pacientes/importar" className={btnGhost}>Importar pacientes</Link>
                <Link href="/admin/pacientes" className={btnGhost}>Ver pacientes</Link>
            </PageHeader>

            <p className="text-sm text-[#5C564D]">
                A cada paciente se le da seguimiento a los 6, 9 y 12 meses de su visita, y a quien lleva más de un año sin venir se le propone una reactivación. Los mensajes salen listos en español o inglés; tú los revisas y los envías con un clic.
            </p>

            <section aria-label="Resumen" className="grid grid-cols-2 gap-3 lg:grid-cols-5">
                <Kpi label="Citas de hoy" value={todays.filter((c) => c.start < Date.parse(`${addDays(today, 1)}T00:00:00-05:00`) && c.start >= Date.parse(`${today}T00:00:00-05:00`)).length} href="/admin/agenda" />
                <Kpi label="Por confirmar" value={toConfirm} tone={toConfirm ? "amber" : undefined} href="/admin/agenda" />
                <Kpi label="Contactar hoy" value={dueNow.length} tone={dueNow.length ? "red" : undefined} />
                <Kpi label="Próximos 30 días" value={soon.length} />
                <Kpi label="Contactados (30 días)" value={recent.length} tone="green" />
            </section>

            {citas.length > 0 && (
                <section className={`${card} flex flex-col gap-3`} aria-label="Citas de hoy y mañana">
                    <div className="flex items-center justify-between gap-3">
                        <h2 className="font-serif text-xl text-[#153D32]">Hoy y mañana</h2>
                        <Link href="/admin/agenda" className="text-sm font-bold text-[#153D32] underline">Abrir agenda</Link>
                    </div>
                    <ul className="grid gap-2 sm:grid-cols-2">
                        {todays.slice(0, 8).map((c) => (
                            <li key={c.id} className="flex items-center gap-3 rounded-xl bg-[#FBF9F5] px-3 py-2 text-sm">
                                <span className="w-16 font-serif text-lg font-semibold text-[#153D32]">{hour(c.start)}</span>
                                <span className="min-w-0 flex-1 truncate font-semibold">{c.nombre}</span>
                                <Badge tone={c.estado === "confirmada" ? "green" : c.estado === "por confirmar" ? "amber" : "neutral"}>{c.estado}</Badge>
                            </li>
                        ))}
                        {todays.length === 0 && <li className="text-sm text-[#5C564D]">Sin citas para hoy ni mañana.</li>}
                    </ul>
                </section>
            )}

            <div className="flex flex-wrap items-end justify-between gap-3">
                <div role="tablist" aria-label="Lista" className="inline-flex overflow-hidden rounded-lg border border-[#CFC5B3]">
                    {([["hoy", "Contactar hoy"], ["proximos", "Próximos 30 días"], ["hechos", "Contactados"]] as const).map(([k, label]) => (
                        <button key={k} role="tab" aria-selected={tab === k} type="button" onClick={() => setTab(k)} className={`min-h-11 px-4 text-sm font-semibold ${tab === k ? "bg-[#153D32] text-[#F6F3ED]" : "bg-white text-[#153D32]"}`}>
                            {label}{needle[k] ? ` (${needle[k]})` : ""}
                        </button>
                    ))}
                </div>
                <label className="flex min-w-[220px] flex-1 flex-col gap-1 text-sm font-semibold sm:max-w-sm">
                    <span className="sr-only">Buscar</span>
                    <input type="search" className={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar por nombre, país, tratamiento…" />
                </label>
            </div>

            {error && <Notice kind="error">{error}</Notice>}
            {ok && <Notice kind="ok">{ok}</Notice>}

            {!docs ? (
                <p className="text-sm text-[#5C564D]">Cargando…</p>
            ) : tab === "hechos" ? (
                done.length === 0 ? <Empty text="Todavía no hay seguimientos hechos en los últimos 30 días." /> : (
                    <ul className="flex flex-col gap-2">
                        {done.map((d) => (
                            <li key={d.id} className={`${card} flex flex-wrap items-center justify-between gap-3 py-3`}>
                                <div>
                                    <p className="font-bold">{d.profile?.nombre || "(sin nombre)"}</p>
                                    <p className="text-sm text-[#5C564D]">Último contacto: {d.lastContactAt ? new Date(d.lastContactAt).toLocaleDateString("es-MX") : "—"}{d.nextDue ? ` · próximo: ${fmtDay(d.nextDue)}` : ""}</p>
                                </div>
                                <Link href={`/admin/pacientes?ficha=${encodeURIComponent(d.id)}`} className={btnGhost}>Ver ficha</Link>
                            </li>
                        ))}
                    </ul>
                )
            ) : list.length === 0 ? (
                <Empty text={tab === "hoy" ? (rows.length || q ? "No hay seguimientos pendientes para hoy con este filtro." : "Nada pendiente para hoy. Cuando marques una cita como «asistió» o importes pacientes, aquí aparecerán sus seguimientos.") : "No hay seguimientos en los próximos 30 días."} />
            ) : (
                <ul className="flex flex-col gap-3">
                    {list.map((r) => <FollowCard key={`${r.key}-${r.follow?.id || "manual"}`} r={r} today={today} onOutcome={(k) => outcome(r, k)} />)}
                </ul>
            )}
        </div>
    );
}

function Kpi({ label, value, tone, href }: { label: string; value: number; tone?: "amber" | "red" | "green"; href?: string }) {
    const color = tone === "red" ? "text-[#8A1F1F]" : tone === "amber" ? "text-[#8A5A00]" : tone === "green" ? "text-[#1F5A36]" : "text-[#153D32]";
    const body = (
        <>
            <span className={`font-serif text-4xl font-semibold leading-none ${color}`}>{value}</span>
            <span className="text-sm font-semibold text-[#4A453D]">{label}</span>
        </>
    );
    const cls = `${card} flex flex-col gap-2 p-4`;
    return href ? <Link href={href} className={`${cls} hover:border-[#153D32]`}>{body}</Link> : <div className={cls}>{body}</div>;
}

function Empty({ text }: { text: string }) {
    return <div className={`${card} text-center text-sm text-[#5C564D]`}>{text}</div>;
}

function FollowCard({ r, today, onOutcome }: { r: Row; today: string; onOutcome: (k: "contactado" | "interesado" | "sin respuesta" | "omitido" | { postpone: number }) => void }) {
    const p = r.doc.profile || {};
    const months = r.follow?.months ?? 0;
    const lang = langOf(p.idioma);
    const msg = useMemo(() => followMessage({ lang, months, nombre: p.nombre || "", interes: r.doc.interes }), [lang, months, p.nombre, r.doc.interes]);
    const [text, setText] = useState(msg.text);
    const [open, setOpen] = useState(false);
    const [snooze, setSnooze] = useState("7");
    const late = daysBetween(r.due, today);
    const accent = late > 0 ? "#B24141" : late === 0 ? "#C98A12" : "#2F6A9A";
    return (
        <li className={`${card} flex flex-col gap-3 p-0`} style={{ borderLeft: `6px solid ${accent}` }}>
            <div className="flex flex-wrap items-start justify-between gap-3 px-5 pt-5">
                <div className="min-w-0">
                    <p className="text-lg font-bold">{p.nombre || "(sin nombre)"} <span className="text-sm font-normal text-[#5C564D]">· {p.pais || "—"} · {(p.idioma || "").toUpperCase() || lang.toUpperCase()}</span></p>
                    <p className="mt-2 flex flex-wrap items-center gap-2">
                        <Badge tone="blue">{r.follow ? followTitle(months) : "Seguimiento programado"}</Badge>
                        <Badge tone={late > 0 ? "red" : late === 0 ? "amber" : "neutral"}>{dueLabel(r.due, today)}</Badge>
                        {r.follow && (r.follow.intentos || 0) > 0 && <Badge>Intento {(r.follow.intentos || 0) + 1}</Badge>}
                    </p>
                    <p className="mt-2 text-sm text-[#4A453D]">Última visita: {fmtDay(r.doc.lastVisit)}{r.doc.interes ? ` · Interés: ${r.doc.interes}` : ""}</p>
                </div>
                <Link href={`/admin/pacientes?ficha=${encodeURIComponent(r.key)}`} className={btnGhost}>Ver ficha</Link>
            </div>

            <div className="px-5">
                <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="text-sm font-bold text-[#153D32] underline">{open ? "Ocultar mensaje" : "Ver y editar mensaje"}</button>
                {open && (
                    <label className="mt-2 flex flex-col gap-1 text-sm font-semibold">
                        Mensaje ({lang === "en" ? "inglés" : "español"})
                        <textarea className={`${input} min-h-28`} value={text} onChange={(e) => setText(e.target.value)} />
                    </label>
                )}
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t border-[#EEE7DA] px-5 py-4">
                {p.whatsapp ? <a href={waLink(p.whatsapp, text)} target="_blank" rel="noreferrer" className={`${btn} border border-[#25D366]/60 bg-[#F1FBF4] text-[#14532D]`}>Escribir por WhatsApp</a> : null}
                {p.correo ? <a href={mailLink(p.correo, msg.subject, text)} className={`${btn} border border-[#CFC5B3] bg-white text-[#153D32]`}>Enviar correo</a> : null}
                <span className="mx-1 hidden h-6 w-px bg-[#E5DDD0] sm:block" aria-hidden="true" />
                <button type="button" onClick={() => onOutcome("contactado")} className={btnPrimary}>Ya lo contacté</button>
                <button type="button" onClick={() => onOutcome("interesado")} className={btnGhost}>Quiere agendar</button>
                <button type="button" onClick={() => onOutcome("sin respuesta")} className={btnGhost}>Sin respuesta</button>
                <span className="flex items-center gap-1">
                    <label className="sr-only" htmlFor={`pos-${r.key}`}>Posponer</label>
                    <select id={`pos-${r.key}`} className={`${input} !w-auto`} value={snooze} onChange={(e) => setSnooze(e.target.value)}>
                        <option value="7">1 semana</option>
                        <option value="30">1 mes</option>
                        <option value="90">3 meses</option>
                    </select>
                    <button type="button" onClick={() => onOutcome({ postpone: Number(snooze) })} className={btnGhost}>Posponer</button>
                </span>
                <button type="button" onClick={() => onOutcome("omitido")} className={`${btnGhost} text-[#8A1F1F]`}>Omitir</button>
            </div>
        </li>
    );
}
