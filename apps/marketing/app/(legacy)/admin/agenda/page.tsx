"use client";

import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { collection, getDocs, orderBy, query, where } from "firebase/firestore";
import { auth } from "@/lib/firebase";
import { requireDb } from "@/lib/settings/client";
import { CITA_ESTADOS } from "@/lib/crm";
import { depositLabel } from "@/lib/agenda/money";
import { Badge, btn, btnDanger, btnGhost, btnPrimary, card, fieldLabel, input, Notice, PageHeader } from "@/components/admin/ui";

interface Cita {
    id: string;
    tipo: "virtual" | "clinica";
    nombre: string;
    whatsapp: string;
    correo: string;
    pais: string;
    idioma: string;
    notas: string;
    start: number;
    estado: string;
    reminderSent?: boolean;
    deposit?: { amount?: number; currency?: string; usd?: number; status: string };
}

/* ---------- Fechas (Cancún es UTC-5 todo el año) ---------- */
const TZ = "America/Cancun";
const dateKey = (ts: number) => new Date(ts - 5 * 3600_000).toISOString().slice(0, 10);
const timeKey = (ts: number) => new Date(ts - 5 * 3600_000).toISOString().slice(11, 16);
const toTs = (date: string, time: string) => Date.parse(`${date}T${time}:00-05:00`);
const hourLabel = (ts: number) => new Intl.DateTimeFormat("es-MX", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(new Date(ts));
const dayLabel = (ts: number) => {
    const s = new Intl.DateTimeFormat("es-MX", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" }).format(new Date(ts)).replace(",", "");
    return s.charAt(0).toUpperCase() + s.slice(1);
};
const relative = (ts: number) => {
    const k = dateKey(ts);
    if (k === dateKey(Date.now())) return "Hoy";
    if (k === dateKey(Date.now() + 86_400_000)) return "Mañana";
    return "";
};

/* ---------- Estados ---------- */
type Tone = "neutral" | "green" | "amber" | "red" | "blue";
const ESTADO: Record<string, { tone: Tone; accent: string; label: string }> = {
    "por confirmar": { tone: "amber", accent: "#C98A12", label: "Por confirmar" },
    confirmada: { tone: "green", accent: "#2F7D4F", label: "Confirmada" },
    reprogramada: { tone: "blue", accent: "#2F6A9A", label: "Reprogramada" },
    cancelada: { tone: "red", accent: "#B24141", label: "Cancelada" },
    "asistió": { tone: "green", accent: "#153D32", label: "Asistió" },
    "no asistió": { tone: "neutral", accent: "#8A8478", label: "No asistió" },
};
const estadoInfo = (e: string) => ESTADO[e] || { tone: "neutral" as Tone, accent: "#8A8478", label: e };

/* ---------- Llamada al servidor ---------- */
async function api(body: Record<string, unknown>): Promise<{ ok: boolean; mailed?: boolean; error?: string }> {
    const u = auth()?.currentUser;
    if (!u) throw new Error("Tu sesión expiró. Vuelve a iniciar sesión.");
    const res = await fetch("/api/admin/agenda", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await u.getIdToken()}` },
        body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.ok) {
        const why: Record<string, string> = {
            calendar: "No se pudo actualizar Google Calendar. No se cambió nada; intenta de nuevo.",
            unauthorized: "Tu sesión no tiene permiso. Vuelve a iniciar sesión.",
            nombre: "Escribe el nombre del paciente.",
            correo: "El correo no es válido.",
            whatsapp: "El WhatsApp debe tener al menos 8 dígitos.",
            fecha: "La fecha u hora no es válida.",
            not_found: "La cita ya no existe.",
        };
        throw new Error(why[json.error] || "No se pudo guardar. Intenta de nuevo.");
    }
    return json;
}

/* ---------- Ventana emergente accesible ---------- */
function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
    const box = useRef<HTMLDivElement>(null);
    const close = useRef(onClose);
    close.current = onClose;
    useEffect(() => {
        const before = document.activeElement as HTMLElement | null;
        box.current?.querySelector<HTMLElement>("input, select, textarea, button")?.focus();
        const onKey = (e: KeyboardEvent) => e.key === "Escape" && close.current();
        document.addEventListener("keydown", onKey);
        return () => {
            document.removeEventListener("keydown", onKey);
            before?.focus();
        };
    }, []);
    return (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-[#153D32]/50 p-0 sm:items-center sm:p-6" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
            <div ref={box} role="dialog" aria-modal="true" aria-label={title} className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-t-3xl bg-[#FBF9F5] p-6 shadow-2xl sm:rounded-3xl">
                <div className="mb-4 flex items-start justify-between gap-3">
                    <h2 className="font-serif text-2xl font-semibold text-[#153D32]">{title}</h2>
                    <button type="button" onClick={onClose} aria-label="Cerrar" className="min-h-11 min-w-11 rounded-lg text-xl text-[#5C564D] hover:bg-[#EEEBE5]">×</button>
                </div>
                {children}
            </div>
        </div>
    );
}

/* ---------- Editar ---------- */
function EditDialog({ cita, onClose, onSaved }: { cita: Cita; onClose: () => void; onSaved: (msg: string) => void }) {
    const [f, setF] = useState({
        nombre: cita.nombre,
        whatsapp: cita.whatsapp,
        correo: cita.correo,
        pais: cita.pais || "",
        date: dateKey(cita.start),
        time: timeKey(cita.start),
        estado: cita.estado,
        notas: cita.notas || "",
    });
    const [notify, setNotify] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
    const start = toTs(f.date, f.time);
    const moved = Number.isFinite(start) && start !== cita.start;

    async function save(e: React.FormEvent) {
        e.preventDefault();
        setBusy(true);
        setError("");
        try {
            const estado = moved && f.estado === cita.estado && cita.estado !== "cancelada" ? "reprogramada" : f.estado;
            const r = await api({ id: cita.id, action: "update", notify, changes: { nombre: f.nombre, whatsapp: f.whatsapp, correo: f.correo, pais: f.pais, notas: f.notas, estado, start } });
            onSaved(r.mailed ? "Cambios guardados y se avisó al paciente por correo." : "Cambios guardados.");
        } catch (err) {
            setError(err instanceof Error ? err.message : "No se pudo guardar.");
            setBusy(false);
        }
    }

    return (
        <Modal title="Editar cita" onClose={onClose}>
            <form onSubmit={save} className="flex flex-col gap-4">
                {error && <Notice kind="error">{error}</Notice>}
                <div className="grid gap-4 sm:grid-cols-2">
                    <label className={`${fieldLabel} sm:col-span-2`}>Nombre del paciente<input className={input} value={f.nombre} onChange={set("nombre")} required maxLength={120} /></label>
                    <label className={fieldLabel}>WhatsApp<input className={input} value={f.whatsapp} onChange={set("whatsapp")} required inputMode="tel" maxLength={40} /></label>
                    <label className={fieldLabel}>Correo<input className={input} type="email" value={f.correo} onChange={set("correo")} required maxLength={160} /></label>
                    <label className={fieldLabel}>Fecha<input className={input} type="date" value={f.date} onChange={set("date")} required /></label>
                    <label className={fieldLabel}>Hora (Cancún)<input className={input} type="time" step={900} value={f.time} onChange={set("time")} required /></label>
                    <label className={fieldLabel}>Estatus
                        <select className={input} value={f.estado} onChange={set("estado")}>
                            {CITA_ESTADOS.map((s) => <option key={s} value={s}>{estadoInfo(s).label}</option>)}
                        </select>
                    </label>
                    <label className={fieldLabel}>País<input className={input} value={f.pais} onChange={set("pais")} maxLength={80} /></label>
                    <label className={`${fieldLabel} sm:col-span-2`}>Notas<textarea className={`${input} min-h-24`} value={f.notas} onChange={set("notas")} maxLength={1000} /></label>
                </div>
                <p className="rounded-xl bg-[#EEF2EF] px-4 py-3 text-sm text-[#24433A]">
                    Tipo de valoración: <strong>{cita.tipo === "virtual" ? "Videollamada" : "En clínica"}</strong>. Al guardar se actualiza también el evento de Google Calendar.
                    {moved && " Estás cambiando el horario: revisa que no choque con otra cita."}
                </p>
                {(moved || f.estado === "cancelada") && (
                    <label className="flex items-start gap-3 text-sm">
                        <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} className="mt-1 size-5" />
                        <span>Avisar al paciente por correo del {f.estado === "cancelada" && cita.estado !== "cancelada" ? "cambio de estatus" : "nuevo horario"}.</span>
                    </label>
                )}
                <div className="flex flex-wrap justify-end gap-2">
                    <button type="button" onClick={onClose} className={btnGhost}>Cancelar</button>
                    <button type="submit" disabled={busy} className={btnPrimary}>{busy ? "Guardando…" : "Guardar cambios"}</button>
                </div>
            </form>
        </Modal>
    );
}

/* ---------- Eliminar / cancelar ---------- */
function DeleteDialog({ cita, onClose, onDone }: { cita: Cita; onClose: () => void; onDone: (msg: string) => void }) {
    const [notify, setNotify] = useState(true);
    const [busy, setBusy] = useState<"" | "cancel" | "delete">("");
    const [error, setError] = useState("");
    const upcoming = cita.start > Date.now() && cita.estado !== "cancelada";

    async function run(kind: "cancel" | "delete") {
        setBusy(kind);
        setError("");
        try {
            const r = kind === "delete"
                ? await api({ id: cita.id, action: "delete", notify })
                : await api({ id: cita.id, action: "update", notify, changes: { estado: "cancelada" } });
            const base = kind === "delete" ? "Cita eliminada del panel y del calendario." : "Cita cancelada y quitada del calendario.";
            onDone(r.mailed ? `${base} Se avisó al paciente por correo.` : base);
        } catch (err) {
            setError(err instanceof Error ? err.message : "No se pudo completar.");
            setBusy("");
        }
    }

    return (
        <Modal title="¿Quitar esta cita?" onClose={onClose}>
            <div className="flex flex-col gap-4">
                {error && <Notice kind="error">{error}</Notice>}
                <p className="text-[#252525]"><strong>{cita.nombre}</strong><br />{dayLabel(cita.start)} · {hourLabel(cita.start)} · {cita.tipo === "virtual" ? "Videollamada" : "En clínica"}</p>
                {cita.deposit?.status === "pagado" && <Notice kind="warn">Esta cita tiene un anticipo pagado. Revisa la política de cancelación y, si corresponde, haz el reembolso desde Stripe.</Notice>}
                <div className="rounded-2xl border border-[#E5DDD0] bg-white p-4">
                    <p className="font-bold text-[#153D32]">Cancelar la cita</p>
                    <p className="mt-1 text-sm text-[#5C564D]">Se quita del calendario pero queda en el historial con estatus «Cancelada». Es lo recomendado.</p>
                    <button type="button" disabled={Boolean(busy) || cita.estado === "cancelada"} onClick={() => run("cancel")} className={`${btnGhost} mt-3`}>{busy === "cancel" ? "Cancelando…" : cita.estado === "cancelada" ? "Ya está cancelada" : "Cancelar cita"}</button>
                </div>
                <div className="rounded-2xl border border-[#E7C4C4] bg-[#FFFAFA] p-4">
                    <p className="font-bold text-[#8A1F1F]">Eliminar definitivamente</p>
                    <p className="mt-1 text-sm text-[#5C564D]">Se borra del panel y del calendario. No se puede deshacer.</p>
                    <button type="button" disabled={Boolean(busy)} onClick={() => run("delete")} className={`${btnDanger} mt-3`}>{busy === "delete" ? "Eliminando…" : "Eliminar definitivamente"}</button>
                </div>
                {upcoming && (
                    <label className="flex items-start gap-3 text-sm">
                        <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} className="mt-1 size-5" />
                        <span>Avisar al paciente por correo.</span>
                    </label>
                )}
                <div className="flex justify-end"><button type="button" onClick={onClose} className={btnGhost}>Volver sin cambios</button></div>
            </div>
        </Modal>
    );
}

/* ---------- Tarjeta de cita ---------- */
function CitaCard({ c, onConfirm, onEdit, onDelete, busy }: { c: Cita; onConfirm: () => void; onEdit: () => void; onDelete: () => void; busy: boolean }) {
    const info = estadoInfo(c.estado);
    const digits = c.whatsapp.replace(/\D/g, "");
    const first = c.nombre.split(" ")[0];
    const wa = `https://wa.me/${digits}?text=${encodeURIComponent(`Hola ${first}, te escribimos de Dental Solutions Puerto Cancún sobre tu cita del ${dayLabel(c.start).toLowerCase()} a las ${hourLabel(c.start)} (hora de Cancún).`)}`;
    const mail = `mailto:${c.correo}?subject=${encodeURIComponent("Tu cita en Dental Solutions Puerto Cancún")}`;
    const canConfirm = c.estado === "por confirmar" || c.estado === "reprogramada";
    const dim = c.estado === "cancelada" || c.estado === "no asistió";
    return (
        <li className={`${card} flex flex-col gap-4 p-0 sm:flex-row ${dim ? "opacity-75" : ""}`} style={{ borderLeft: `6px solid ${info.accent}` }}>
            <div className="flex items-center gap-3 px-5 pt-5 sm:w-36 sm:flex-col sm:items-start sm:justify-start sm:pb-5 sm:pr-0">
                <p className="font-serif text-3xl font-semibold leading-none text-[#153D32]">{hourLabel(c.start)}</p>
                {relative(c.start) && <span className="rounded-full bg-[#153D32] px-3 py-1 text-xs font-bold text-[#F6F3ED]">{relative(c.start)}</span>}
            </div>
            <div className="min-w-0 flex-1 px-5 sm:py-5 sm:pl-0">
                <p className="text-lg font-bold text-[#252525]">{c.nombre}</p>
                <p className="mt-2 flex flex-wrap items-center gap-2">
                    <Badge tone={info.tone}>{info.label}</Badge>
                    <Badge tone={c.tipo === "virtual" ? "blue" : "green"}>{c.tipo === "virtual" ? "Videollamada" : "En clínica"}</Badge>
                    {c.deposit && <Badge tone={c.deposit.status === "pagado" ? "green" : "amber"}>Anticipo {depositLabel(c.deposit)} · {c.deposit.status}</Badge>}
                    {c.reminderSent && <Badge>Recordatorio enviado</Badge>}
                </p>
                <dl className="mt-3 grid gap-x-6 gap-y-1 text-sm text-[#4A453D] sm:grid-cols-2">
                    <div className="flex gap-2"><dt className="font-semibold">WhatsApp</dt><dd className="truncate">{c.whatsapp}</dd></div>
                    <div className="flex gap-2"><dt className="font-semibold">Correo</dt><dd className="truncate">{c.correo}</dd></div>
                    <div className="flex gap-2"><dt className="font-semibold">País</dt><dd>{c.pais || "—"} · {(c.idioma || "").toUpperCase()}</dd></div>
                </dl>
                {c.notas && <p className="mt-3 rounded-xl bg-[#F6F3ED] px-3 py-2 text-sm text-[#5C564D]">{c.notas}</p>}
            </div>
            <div className="flex flex-col gap-2 border-t border-[#EEE7DA] px-5 py-4 sm:w-52 sm:border-l sm:border-t-0 sm:py-5">
                {canConfirm && <button type="button" onClick={onConfirm} disabled={busy} className={btnPrimary}>{busy ? "Confirmando…" : "Confirmar cita"}</button>}
                <div className="grid grid-cols-2 gap-2">
                    <a href={wa} target="_blank" rel="noreferrer" className={`${btn} border border-[#25D366]/60 bg-[#F1FBF4] text-[#14532D]`}>WhatsApp</a>
                    <a href={mail} className={`${btn} border border-[#CFC5B3] bg-white text-[#153D32]`}>Correo</a>
                </div>
                <div className="grid grid-cols-2 gap-2">
                    <button type="button" onClick={onEdit} className={btnGhost}>Editar</button>
                    <button type="button" onClick={onDelete} className={btnDanger}>Eliminar</button>
                </div>
            </div>
        </li>
    );
}

/* ---------- Página ---------- */
export default function Agenda() {
    const [citas, setCitas] = useState<Cita[] | null>(null);
    const [view, setView] = useState<"proximas" | "pasadas">("proximas");
    const [filtro, setFiltro] = useState<string>("activas");
    const [q, setQ] = useState("");
    const [error, setError] = useState("");
    const [ok, setOk] = useState("");
    const [edit, setEdit] = useState<Cita | null>(null);
    const [del, setDel] = useState<Cita | null>(null);
    const [busyId, setBusyId] = useState("");
    const [tick, setTick] = useState(0);
    const reload = useCallback(() => setTick((t) => t + 1), []);

    useEffect(() => {
        setCitas(null);
        const now = Date.now() - 2 * 3600_000;
        const q2 = view === "proximas"
            ? query(collection(requireDb(), "appointments"), where("start", ">=", now), orderBy("start", "asc"))
            : query(collection(requireDb(), "appointments"), where("start", "<", now), orderBy("start", "desc"));
        getDocs(q2)
            .then((s) => setCitas(s.docs.slice(0, 300).map((d) => ({ id: d.id, ...(d.data() as Omit<Cita, "id">) }))))
            .catch((e) => setError(e.message));
    }, [view, tick]);

    const counts = useMemo(() => {
        const m: Record<string, number> = {};
        for (const c of citas || []) m[c.estado] = (m[c.estado] || 0) + 1;
        return m;
    }, [citas]);

    const visible = useMemo(() => {
        const term = q.trim().toLowerCase();
        const digits = term.replace(/\D/g, "");
        return (citas || []).filter((c) => {
            if (filtro === "activas" ? c.estado === "cancelada" : filtro !== "todas" && c.estado !== filtro) return false;
            if (!term) return true;
            return c.nombre.toLowerCase().includes(term) || c.correo.toLowerCase().includes(term) || (digits.length >= 3 && c.whatsapp.replace(/\D/g, "").includes(digits));
        });
    }, [citas, filtro, q]);

    const groups = useMemo(() => {
        const m = new Map<string, Cita[]>();
        for (const c of visible) m.set(dayLabel(c.start), [...(m.get(dayLabel(c.start)) || []), c]);
        return [...m.entries()];
    }, [visible]);

    async function confirm(c: Cita) {
        setBusyId(c.id);
        setError("");
        setOk("");
        try {
            await api({ id: c.id, action: "update", changes: { estado: "confirmada" } });
            setCitas((all) => all?.map((x) => (x.id === c.id ? { ...x, estado: "confirmada" } : x)) || null);
            setOk(`Cita de ${c.nombre} confirmada. Avísale por WhatsApp para que lo sepa.`);
        } catch (e) {
            setError(e instanceof Error ? e.message : "No se pudo confirmar.");
        } finally {
            setBusyId("");
        }
    }

    const done = (msg: string) => {
        setEdit(null);
        setDel(null);
        setError("");
        setOk(msg);
        reload();
    };

    const chips: [string, string][] = [
        ["activas", "Activas"],
        ["por confirmar", `Por confirmar${counts["por confirmar"] ? ` (${counts["por confirmar"]})` : ""}`],
        ["confirmada", `Confirmadas${counts.confirmada ? ` (${counts.confirmada})` : ""}`],
        ["cancelada", `Canceladas${counts.cancelada ? ` (${counts.cancelada})` : ""}`],
        ["todas", "Todas"],
    ];

    return (
        <div className="flex max-w-5xl flex-col gap-6">
            <PageHeader kicker="Operación" title="Agenda">
                <div role="group" aria-label="Periodo" className="inline-flex overflow-hidden rounded-lg border border-[#CFC5B3]">
                    {(["proximas", "pasadas"] as const).map((v) => (
                        <button key={v} type="button" onClick={() => setView(v)} aria-pressed={view === v} className={`min-h-11 px-4 text-sm font-semibold ${view === v ? "bg-[#153D32] text-[#F6F3ED]" : "bg-white text-[#153D32]"}`}>
                            {v === "proximas" ? "Próximas" : "Pasadas"}
                        </button>
                    ))}
                </div>
            </PageHeader>

            <p className="text-sm text-[#5C564D]">
                Citas pedidas desde el sitio. Confirmar, editar, cancelar o eliminar una cita aquí también actualiza el evento de Google Calendar. Las horas son de Cancún.
            </p>

            <div className="flex flex-col gap-3">
                <div role="group" aria-label="Filtrar por estatus" className="flex flex-wrap gap-2">
                    {chips.map(([k, label]) => (
                        <button key={k} type="button" onClick={() => setFiltro(k)} aria-pressed={filtro === k} className={`min-h-11 rounded-full border px-4 text-sm font-semibold ${filtro === k ? "border-[#153D32] bg-[#153D32] text-[#F6F3ED]" : "border-[#CFC5B3] bg-white text-[#153D32]"}`}>{label}</button>
                    ))}
                </div>
                <label className="sr-only" htmlFor="buscar-cita">Buscar cita</label>
                <input id="buscar-cita" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar por nombre, correo o WhatsApp" className={`${input} max-w-md`} />
            </div>

            {error && <Notice kind="error">{error}</Notice>}
            {ok && <Notice kind="ok">{ok}</Notice>}

            {!citas ? (
                <p className="text-sm text-[#5C564D]">Cargando…</p>
            ) : groups.length === 0 ? (
                <div className={`${card} text-center`}>
                    <p className="font-serif text-xl text-[#153D32]">No hay citas {view === "proximas" ? "próximas" : "pasadas"}{filtro !== "todas" || q ? " con este filtro" : ""}.</p>
                    {(filtro !== "todas" || q) && <button type="button" onClick={() => { setFiltro("todas"); setQ(""); }} className={`${btnGhost} mt-3`}>Quitar filtros</button>}
                </div>
            ) : (
                groups.map(([d, list]) => (
                    <section key={d} aria-label={d}>
                        <h2 className="mb-3 flex items-baseline gap-3 font-serif text-xl font-semibold text-[#153D32]">
                            {d}
                            <span className="font-sans text-sm font-normal text-[#5C564D]">{list.length} {list.length === 1 ? "cita" : "citas"}</span>
                        </h2>
                        <ul className="flex flex-col gap-3">
                            {list.map((c) => (
                                <CitaCard key={c.id} c={c} busy={busyId === c.id} onConfirm={() => confirm(c)} onEdit={() => setEdit(c)} onDelete={() => setDel(c)} />
                            ))}
                        </ul>
                    </section>
                ))
            )}

            {edit && <EditDialog cita={edit} onClose={() => setEdit(null)} onSaved={done} />}
            {del && <DeleteDialog cita={del} onClose={() => setDel(null)} onDone={done} />}
        </div>
    );
}
