"use client";

import Link from "next/link";
import { ChangeEvent, useMemo, useState } from "react";
import { auth } from "@/lib/firebase";
import { buildFollows, followTitle, parseCsv, readImport, TEMPLATE_CSV, todayCancun } from "@/lib/followups";
import { Badge, btnGhost, btnPrimary, card, download, Notice, PageHeader } from "@/components/admin/ui";

/** Splits the file into chunks of at most `size` patient rows (header repeated), re-quoting every cell. */
function chunks(text: string, size: number) {
    const table = parseCsv(text);
    const q = (c: string) => `"${c.replace(/"/g, '""')}"`;
    const out: string[] = [];
    for (let i = 1; i < table.length; i += size) out.push([table[0], ...table.slice(i, i + size)].map((r) => r.map(q).join(",")).join("\n"));
    return out;
}

export default function Importar() {
    const [text, setText] = useState("");
    const [name, setName] = useState("");
    const [busy, setBusy] = useState(false);
    const [progress, setProgress] = useState(0);
    const [result, setResult] = useState<{ imported: number; failed: number } | null>(null);
    const [error, setError] = useState("");
    const today = todayCancun();

    const check = useMemo(() => (text ? readImport(text, today) : null), [text, today]);
    const plan = useMemo(() => {
        const count: Record<string, number> = {};
        for (const r of check?.rows || []) for (const f of buildFollows(r.ultimaVisita, today)) count[followTitle(f.months)] = (count[followTitle(f.months)] || 0) + 1;
        return count;
    }, [check, today]);

    async function onFile(e: ChangeEvent<HTMLInputElement>) {
        const f = e.target.files?.[0];
        setResult(null);
        setError("");
        if (!f) return;
        if (f.size > 380_000) return setError("El archivo es muy grande. Súbelo en partes de hasta 2,000 pacientes.");
        if (!/\.(csv|txt)$/i.test(f.name)) return setError("Usa un archivo CSV. En Excel: Archivo → Guardar como → «CSV UTF-8».");
        setName(f.name);
        setText(await f.text());
    }

    async function run() {
        if (!check?.rows.length) return;
        const u = auth()?.currentUser;
        if (!u) return setError("Tu sesión expiró. Vuelve a iniciar sesión.");
        setBusy(true);
        setError("");
        setResult(null);
        let imported = 0;
        let failed = 0;
        try {
            const parts = chunks(text, 200);
            for (const [i, csv] of parts.entries()) {
                const res = await fetch("/api/admin/pacientes/import", {
                    method: "POST",
                    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await u.getIdToken()}` },
                    body: JSON.stringify({ csv }),
                });
                const j = await res.json().catch(() => ({}));
                if (!res.ok || !j.ok) throw new Error(res.status === 401 ? "Solo el administrador puede importar pacientes." : "No se pudo importar. Revisa el archivo e inténtalo de nuevo.");
                imported += j.imported || 0;
                failed += (j.failed || []).length;
                setProgress(Math.round(((i + 1) / parts.length) * 100));
            }
            setResult({ imported, failed });
        } catch (e) {
            setError(e instanceof Error ? e.message : "No se pudo importar.");
            if (imported) setResult({ imported, failed });
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="flex max-w-5xl flex-col gap-6">
            <PageHeader kicker="Pacientes" title="Importar pacientes anteriores">
                <Link href="/admin/pacientes" className={btnGhost}>Volver a pacientes</Link>
            </PageHeader>

            <Notice kind="warn">
                Antes de importar, confirma con la clínica que estas personas aceptaron el aviso de privacidad y pueden ser contactadas. En staging usa solo datos ficticios. Los datos de pacientes son confidenciales.
            </Notice>

            <section className={`${card} flex flex-col gap-4`}>
                <h2 className="font-serif text-2xl text-[#153D32]">1. Prepara tu archivo</h2>
                <p className="text-sm text-[#4A453D]">
                    Una fila por paciente. Columnas obligatorias: <strong>nombre</strong>, <strong>whatsapp</strong> (con lada de país) o <strong>correo</strong>, y <strong>última visita</strong>. Opcionales: país, idioma (es/en) y tratamiento. Fechas como 2026-03-14 o 14/03/2026.
                </p>
                <div>
                    <button type="button" onClick={() => download("plantilla-pacientes.csv", TEMPLATE_CSV, "text/csv;charset=utf-8")} className={btnGhost}>Descargar plantilla de ejemplo</button>
                </div>
            </section>

            <section className={`${card} flex flex-col gap-4`}>
                <h2 className="font-serif text-2xl text-[#153D32]">2. Elige el archivo</h2>
                <label className="flex flex-col gap-2 text-sm font-semibold">
                    Archivo CSV
                    <input type="file" accept=".csv,.txt,text/csv" onChange={onFile} disabled={busy} className="min-h-11 rounded-lg border border-[#CFC5B3] bg-white p-2 font-normal" />
                </label>
                {error && <Notice kind="error">{error}</Notice>}
            </section>

            {check && (
                <section className={`${card} flex flex-col gap-4`} aria-live="polite">
                    <h2 className="font-serif text-2xl text-[#153D32]">3. Revisa y confirma</h2>
                    {check.missing.length > 0 ? (
                        <Notice kind="error">A «{name}» le faltan columnas: {check.missing.join(", ")}. Revisa los nombres de la primera fila o usa la plantilla.</Notice>
                    ) : (
                        <>
                            <p className="flex flex-wrap items-center gap-2 text-sm">
                                <Badge tone="green">{check.rows.length} listos</Badge>
                                {check.errors.length > 0 && <Badge tone="amber">{check.errors.length} con problemas (se omiten)</Badge>}
                            </p>
                            {check.rows.length > 0 && (
                                <p className="text-sm text-[#4A453D]">
                                    Se crearán estos seguimientos: {Object.entries(plan).map(([k, v]) => `${k}: ${v}`).join(" · ")}. A quien tiene más de un año sin venir se le crea una sola «Reactivación» para hoy.
                                </p>
                            )}
                            {check.errors.length > 0 && (
                                <details className="rounded-xl bg-[#FBF9F5] p-3 text-sm">
                                    <summary className="cursor-pointer font-semibold">Ver filas con problemas</summary>
                                    <ul className="mt-2 flex list-disc flex-col gap-1 pl-5">
                                        {check.errors.slice(0, 50).map((e, i) => <li key={i}>Fila {e.line}: {e.message}</li>)}
                                    </ul>
                                </details>
                            )}
                            {check.rows.length > 0 && (
                                <div className="overflow-x-auto">
                                    <table className="w-full min-w-[560px] text-left text-sm">
                                        <thead className="text-xs uppercase tracking-wide text-[#5C564D]"><tr><th className="py-2 pr-3">Nombre</th><th className="pr-3">Contacto</th><th className="pr-3">País</th><th className="pr-3">Última visita</th></tr></thead>
                                        <tbody>
                                            {check.rows.slice(0, 5).map((r) => (
                                                <tr key={r.line} className="border-t border-[#EEE7DA]"><td className="py-2 pr-3 font-semibold">{r.nombre}</td><td className="pr-3">{r.whatsapp || r.correo}</td><td className="pr-3">{r.pais || "—"}</td><td className="pr-3">{r.ultimaVisita}</td></tr>
                                            ))}
                                        </tbody>
                                    </table>
                                    {check.rows.length > 5 && <p className="mt-2 text-xs text-[#5C564D]">Vista previa de 5 de {check.rows.length}.</p>}
                                </div>
                            )}
                            <div className="flex flex-wrap items-center gap-3">
                                <button type="button" onClick={run} disabled={busy || !check.rows.length} className={btnPrimary}>{busy ? `Importando… ${progress}%` : `Importar ${check.rows.length} pacientes`}</button>
                            </div>
                        </>
                    )}
                    {result && (
                        <Notice kind={result.failed ? "warn" : "ok"}>
                            Se importaron {result.imported} pacientes{result.failed ? `; ${result.failed} no se pudieron guardar` : ""}. Ve a <Link href="/admin/seguimiento" className="font-bold underline">Seguimiento</Link> para ver a quién contactar primero.
                        </Notice>
                    )}
                </section>
            )}
        </div>
    );
}
