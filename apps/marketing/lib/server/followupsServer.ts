import "server-only";
import { personKey } from "@/lib/crm";
import { Follow, nextDue, reschedule, todayCancun } from "@/lib/followups";
import { adminDb, FieldValue } from "./firebaseAdmin";

export interface VisitPerson {
    nombre: string;
    whatsapp: string;
    correo: string;
    pais?: string;
    idioma?: string;
    interes?: string;
}

/**
 * Records a visit in the patient's CRM card (crm/{key}) and (re)builds the
 * 6, 9 and 12 month follow-ups. Safe to call again for the same visit.
 * Returns false when Firebase Admin is not configured.
 */
export async function saveVisit(p: VisitPerson, base: string, opts: { imported?: boolean } = {}): Promise<boolean> {
    const db = adminDb();
    if (!db) return false;
    const today = todayCancun();
    const key = personKey(p.whatsapp, p.correo);
    const ref = db.collection("crm").doc(key);
    const snap = await ref.get();
    const cur = snap.data() || {};
    // Never move the "last visit" backwards.
    const lastVisit = typeof cur.lastVisit === "string" && cur.lastVisit > base ? cur.lastVisit : base;
    const followups = reschedule((cur.followups as Follow[]) || [], lastVisit, today);
    const profile = { nombre: p.nombre, whatsapp: p.whatsapp, correo: p.correo, pais: p.pais || "", idioma: p.idioma || "" };
    const data: Record<string, unknown> = {
        lastVisit,
        followups,
        nextDue: nextDue(followups) ?? FieldValue.delete(),
        profile: { ...((cur.profile as object) || {}), ...Object.fromEntries(Object.entries(profile).filter(([, v]) => v)) },
        updatedAt: Date.now(),
    };
    if (p.interes) data.interes = p.interes;
    if (opts.imported && !snap.exists) data.imported = true;
    await ref.set(data, { merge: true });
    return true;
}
