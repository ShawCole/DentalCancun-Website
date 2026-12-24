import { NextRequest, NextResponse } from "next/server";
import { readImport, todayCancun } from "@/lib/followups";
import { panelUser } from "@/lib/server/auth";
import { adminConfigured } from "@/lib/server/firebaseAdmin";
import { saveVisit } from "@/lib/server/followupsServer";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Loads past patients from a CSV (admin only). The browser sends the file text in
 * chunks of up to 200 rows; every row is checked again here and creates or updates
 * the patient's card with the 6, 9 and 12 month follow-ups.
 */
export async function POST(req: NextRequest) {
    const user = await panelUser(req.headers.get("authorization"), ["admin"]);
    if (!user) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
    if (!adminConfigured()) return NextResponse.json({ ok: false, error: "firebase" }, { status: 503 });
    const p = await req.json().catch(() => ({}));
    const csv = String(p.csv || "");
    if (csv.length > 400_000) return NextResponse.json({ ok: false, error: "size" }, { status: 413 });
    const check = readImport(csv, todayCancun());
    if (check.missing.length) return NextResponse.json({ ok: false, error: "columns", missing: check.missing }, { status: 422 });
    const rows = check.rows.slice(0, 200);
    let imported = 0;
    const failed: number[] = [];
    for (const r of rows) {
        const ok = await saveVisit({ nombre: r.nombre, whatsapp: r.whatsapp, correo: r.correo, pais: r.pais, idioma: r.idioma, interes: r.interes }, r.ultimaVisita, { imported: true }).catch(() => false);
        if (ok) imported++;
        else failed.push(r.line);
    }
    return NextResponse.json({ ok: true, imported, skipped: check.errors.length, failed });
}
