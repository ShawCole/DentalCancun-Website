/**
 * Patient follow-ups (6, 9 and 12 months after a visit, or a one-off "reactivation").
 * Pure functions, shared by the admin panel (browser) and the server routes.
 * Dates are plain "YYYY-MM-DD" strings in Cancún time, so they compare as text.
 */

export const INTERVALS = [6, 9, 12] as const;

export type FollowStatus = "pendiente" | "contactado" | "interesado" | "sin respuesta" | "omitido";

export interface Follow {
    id: string;
    /** 6, 9 or 12 months after the visit; 0 = reactivation of a lapsed patient. */
    months: number;
    due: string;
    base: string;
    status: FollowStatus;
    intentos?: number;
    doneAt?: number;
    by?: string;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Today's date in Cancún (UTC-5 all year). */
export const todayCancun = (now = Date.now()) => new Date(now - 5 * 3600_000).toISOString().slice(0, 10);

export const isDate = (s: unknown): boolean => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T12:00:00Z`)) && new Date(`${s}T12:00:00Z`).toISOString().slice(0, 10) === s;

/** Adds days to a date string. */
export function addDays(date: string, days: number) {
    const d = new Date(`${date}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

/** Adds months, keeping the day when it exists (Aug 31 + 6 months = Feb 28/29). */
export function addMonths(date: string, months: number) {
    const [y, m, d] = date.split("-").map(Number);
    const total = m - 1 + months;
    const year = y + Math.floor(total / 12);
    const month = ((total % 12) + 12) % 12;
    const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    return `${year}-${pad(month + 1)}-${pad(Math.min(d, last))}`;
}

export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);

/**
 * Builds the follow-ups for a visit on `base`.
 * Entries that are already more than `grace` days late are dropped, because
 * contacting someone about a visit from years ago needs a different message:
 * if nothing is left, one reactivation entry is due today.
 */
export function buildFollows(base: string, today: string, grace = 45): Follow[] {
    const list = INTERVALS.map((months) => ({ id: `${base}-${months}`, months: months as number, due: addMonths(base, months), base, status: "pendiente" as FollowStatus })).filter((f) => daysBetween(f.due, today) <= grace);
    return list.length ? list : [{ id: `${base}-0`, months: 0, due: today, base, status: "pendiente" }];
}

/**
 * New visit date: keeps the history (anything already handled), drops pending
 * entries from an older visit, and adds the ones for the new date.
 * Calling it twice with the same date changes nothing.
 */
export function reschedule(current: Follow[] = [], base: string, today: string): Follow[] {
    const kept = current.filter((f) => f.status !== "pendiente" || f.base === base);
    const have = new Set(kept.map((f) => f.id));
    return [...kept, ...buildFollows(base, today).filter((f) => !have.has(f.id))].sort((a, b) => a.due.localeCompare(b.due));
}

/** Earliest pending due date, or null: this is what the "Contact today" list queries. */
export const nextDue = (list: Follow[] = []) => list.filter((f) => f.status === "pendiente").map((f) => f.due).sort()[0] || null;

export function dueLabel(due: string, today: string) {
    const d = daysBetween(today, due);
    if (d === 0) return "Hoy";
    if (d === 1) return "Mañana";
    if (d > 1) return `En ${d} días`;
    return d === -1 ? "Venció ayer" : `Venció hace ${-d} días`;
}

export const followTitle = (months: number) => (months === 0 ? "Reactivación" : `${months} meses`);

/* ---------- Messages ---------- */

export type Lang = "es" | "en";
export const langOf = (idioma = ""): Lang => (/^(en|ingl)/i.test(idioma.trim()) ? "en" : "es");
const firstName = (n: string) => n.trim().split(/\s+/)[0] || "";

export function followMessage(o: { lang: Lang; months: number; nombre: string; interes?: string }) {
    const n = firstName(o.nombre);
    const interest = o.interes?.trim();
    if (o.lang === "en") {
        const hi = n ? `Hi ${n}, ` : "Hi, ";
        const body: Record<number, string> = {
            6: `it's the team at Dental Solutions Puerto Cancún. It's been about 6 months since your visit, and we'd love to hear how your smile is doing. Want us to send a few times for a check-up?`,
            9: `it's the team at Dental Solutions Puerto Cancún. It's been around 9 months since your visit. How are your teeth and your bite feeling? If anything has changed or you have questions about caring for your treatment, we're happy to help.`,
            12: `it's the team at Dental Solutions Puerto Cancún. It's been a year since your visit, a good time for a yearly check-up. Want us to send a few times that work?`,
            0: interest
                ? `it's the team at Dental Solutions Puerto Cancún. It's been a while! If you're still thinking about ${interest}, we'd be glad to pick up where we left off. Want to set up a quick video call?`
                : `it's the team at Dental Solutions Puerto Cancún. It's been a while! If you're still thinking about improving your smile, we'd be glad to pick up where we left off. Want to set up a quick video call?`,
        };
        return { subject: o.months === 0 ? "Checking in from Dental Solutions Puerto Cancún" : "How is your smile doing?", text: `${hi}${body[o.months] || body[6]}` };
    }
    const hi = n ? `Hola ${n}, ` : "Hola, ";
    const body: Record<number, string> = {
        6: `te escribimos de Dental Solutions Puerto Cancún. Han pasado 6 meses desde tu visita y queremos saber cómo va tu sonrisa. ¿Te compartimos horarios para una revisión de seguimiento?`,
        9: `te escribimos de Dental Solutions Puerto Cancún. Han pasado unos 9 meses desde tu visita. ¿Cómo sientes tus dientes y tu mordida? Si notaste algún cambio o tienes dudas sobre el cuidado de tu tratamiento, con gusto te orientamos.`,
        12: `te escribimos de Dental Solutions Puerto Cancún. Ya se cumplió un año de tu visita, un buen momento para tu revisión anual. ¿Te compartimos horarios?`,
        0: interest
            ? `te escribimos de Dental Solutions Puerto Cancún. Hace tiempo que no platicamos. Si sigues pensando en ${interest}, con gusto retomamos tu caso. ¿Te late que agendemos una videollamada?`
            : `te escribimos de Dental Solutions Puerto Cancún. Hace tiempo que no platicamos. Si sigues pensando en mejorar tu sonrisa, con gusto retomamos tu caso. ¿Te late que agendemos una videollamada?`,
    };
    return { subject: o.months === 0 ? "Te escribimos de Dental Solutions Puerto Cancún" : "¿Cómo va tu sonrisa?", text: `${hi}${body[o.months] || body[6]}` };
}

export const waLink = (whatsapp: string, text: string) => `https://wa.me/${whatsapp.replace(/\D/g, "")}?text=${encodeURIComponent(text)}`;
export const mailLink = (correo: string, subject: string, text: string) => `mailto:${correo}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;

/* ---------- CSV import ---------- */

export interface ImportRow {
    nombre: string;
    whatsapp: string;
    correo: string;
    pais: string;
    idioma: string;
    ultimaVisita: string;
    interes: string;
}

/** Small CSV reader: quoted cells, "," or ";" as separator, BOM, Windows line breaks. */
export function parseCsv(text: string): string[][] {
    const src = text.replace(/^\uFEFF/, "");
    const first = src.split(/\r?\n/, 1)[0] || "";
    const sep = (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ";" : ",";
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = "";
    let quoted = false;
    for (let i = 0; i < src.length; i++) {
        const ch = src[i];
        if (quoted) {
            if (ch === '"' && src[i + 1] === '"') {
                cell += '"';
                i++;
            } else if (ch === '"') quoted = false;
            else cell += ch;
        } else if (ch === '"') quoted = true;
        else if (ch === sep) {
            row.push(cell);
            cell = "";
        } else if (ch === "\n" || ch === "\r") {
            if (ch === "\r" && src[i + 1] === "\n") i++;
            row.push(cell);
            cell = "";
            if (row.some((c) => c.trim())) rows.push(row);
            row = [];
        } else cell += ch;
    }
    row.push(cell);
    if (row.some((c) => c.trim())) rows.push(row);
    return rows;
}

const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const HEADERS: Record<keyof ImportRow, string[]> = {
    nombre: ["nombre", "name", "paciente", "patient", "nombre completo", "full name"],
    whatsapp: ["whatsapp", "telefono", "phone", "celular", "movil", "mobile", "tel"],
    correo: ["correo", "email", "e mail", "mail", "correo electronico"],
    pais: ["pais", "country"],
    idioma: ["idioma", "language", "lang"],
    ultimaVisita: ["ultima visita", "fecha", "fecha de visita", "last visit", "visit date", "date", "ultima cita"],
    interes: ["tratamiento", "interes", "treatment", "tratamiento de interes", "procedimiento"],
};

/** Accepts 2026-03-14, 14/03/2026 (day first, as in Mexico) and 14-03-2026. */
export function parseDate(s: string): string | null {
    const t = s.trim();
    if (isDate(t)) return t;
    const m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
    if (!m) return null;
    const out = `${m[3]}-${pad(Number(m[2]))}-${pad(Number(m[1]))}`;
    return isDate(out) ? out : null;
}

export interface ImportCheck {
    rows: (ImportRow & { line: number })[];
    errors: { line: number; message: string }[];
    missing: string[];
}

export function readImport(text: string, today: string): ImportCheck {
    const table = parseCsv(text);
    const out: ImportCheck = { rows: [], errors: [], missing: [] };
    if (table.length < 2) {
        out.errors.push({ line: 1, message: "El archivo no tiene filas de pacientes." });
        return out;
    }
    const head = table[0].map(norm);
    const col = {} as Record<keyof ImportRow, number>;
    for (const k of Object.keys(HEADERS) as (keyof ImportRow)[]) col[k] = head.findIndex((h) => HEADERS[k].includes(h));
    if (col.nombre < 0) out.missing.push("nombre");
    if (col.whatsapp < 0 && col.correo < 0) out.missing.push("whatsapp o correo");
    if (col.ultimaVisita < 0) out.missing.push("última visita");
    if (out.missing.length) return out;
    const seen = new Set<string>();
    table.slice(1, 5001).forEach((r, i) => {
        const line = i + 2;
        const get = (k: keyof ImportRow) => (col[k] >= 0 ? (r[col[k]] || "").trim() : "");
        const nombre = get("nombre").slice(0, 120);
        const whatsapp = get("whatsapp").slice(0, 40);
        const correo = get("correo").slice(0, 160);
        const visita = parseDate(get("ultimaVisita"));
        if (!nombre) return void out.errors.push({ line, message: "Falta el nombre." });
        if (whatsapp.replace(/\D/g, "").length < 8 && !/^\S+@\S+\.\S+$/.test(correo)) return void out.errors.push({ line, message: "Necesita un WhatsApp (con lada de país) o un correo válido." });
        if (whatsapp && whatsapp.replace(/\D/g, "").length < 8) return void out.errors.push({ line, message: "El WhatsApp es muy corto." });
        if (correo && !/^\S+@\S+\.\S+$/.test(correo)) return void out.errors.push({ line, message: "El correo no es válido." });
        if (!visita) return void out.errors.push({ line, message: "La fecha de última visita no es válida (usa 2026-03-14 o 14/03/2026)." });
        if (visita > today) return void out.errors.push({ line, message: "La última visita está en el futuro." });
        const dup = `${whatsapp.replace(/\D/g, "").slice(-10)}|${correo.toLowerCase()}`;
        if (seen.has(dup)) return void out.errors.push({ line, message: "Repetido en el archivo." });
        seen.add(dup);
        out.rows.push({ line, nombre, whatsapp, correo, pais: get("pais").slice(0, 80), idioma: get("idioma").slice(0, 20), ultimaVisita: visita, interes: get("interes").slice(0, 120) });
    });
    return out;
}

export const TEMPLATE_CSV = "nombre,whatsapp,correo,pais,idioma,ultima visita,tratamiento\nMaria Prueba,+1 512 555 0100,maria.prueba@example.com,Estados Unidos,en,2026-03-14,Carillas\nJuan Ejemplo,+52 998 555 0101,juan.ejemplo@example.com,México,es,14/09/2025,Implantes\n";
