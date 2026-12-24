import { describe, expect, it } from "vitest";
import { addMonths, buildFollows, dueLabel, followMessage, nextDue, parseCsv, readImport, reschedule } from "./followups";

describe("fechas", () => {
    it("suma meses sin pasarse del fin de mes", () => {
        expect(addMonths("2026-08-31", 6)).toBe("2027-02-28");
        expect(addMonths("2027-08-31", 6)).toBe("2028-02-29");
        expect(addMonths("2026-03-14", 9)).toBe("2026-12-14");
        expect(addMonths("2026-12-24", 12)).toBe("2027-12-24");
    });
    it("etiqueta los vencimientos", () => {
        expect(dueLabel("2026-12-24", "2026-12-24")).toBe("Hoy");
        expect(dueLabel("2026-12-20", "2026-12-24")).toBe("Venció hace 4 días");
        expect(dueLabel("2026-12-30", "2026-12-24")).toBe("En 6 días");
    });
});

describe("seguimientos", () => {
    it("crea 6, 9 y 12 meses después de una visita de hoy", () => {
        const f = buildFollows("2026-12-24", "2026-12-24");
        expect(f.map((x) => [x.months, x.due])).toEqual([[6, "2027-06-24"], [9, "2027-09-24"], [12, "2027-12-24"]]);
    });
    it("a un paciente antiguo le toca una sola reactivación", () => {
        const f = buildFollows("2024-01-10", "2026-12-24");
        expect(f).toHaveLength(1);
        expect(f[0]).toMatchObject({ months: 0, due: "2026-12-24" });
    });
    it("conserva el de 12 meses si apenas venció", () => {
        const f = buildFollows("2025-12-01", "2026-12-24");
        expect(f.map((x) => x.months)).toEqual([12]);
    });
    it("es idempotente y reemplaza los pendientes de una visita anterior", () => {
        const a = reschedule([], "2026-06-01", "2026-06-01");
        expect(reschedule(a, "2026-06-01", "2026-06-01")).toEqual(a);
        const done = a.map((f) => (f.months === 6 ? { ...f, status: "contactado" as const } : f));
        const b = reschedule(done, "2026-12-01", "2026-12-01");
        expect(b.filter((f) => f.base === "2026-06-01").map((f) => f.months)).toEqual([6]);
        expect(b.filter((f) => f.base === "2026-12-01")).toHaveLength(3);
    });
    it("nextDue ignora lo ya atendido", () => {
        const f = buildFollows("2026-06-01", "2026-06-01");
        expect(nextDue(f)).toBe("2026-12-01");
        expect(nextDue(f.map((x) => ({ ...x, status: "omitido" as const })))).toBeNull();
        expect(nextDue([])).toBeNull();
    });
});

describe("mensajes", () => {
    it("respeta el idioma y no promete nada", () => {
        const es = followMessage({ lang: "es", months: 6, nombre: "Ana López" });
        const en = followMessage({ lang: "en", months: 12, nombre: "Ann Lee" });
        expect(es.text.startsWith("Hola Ana,")).toBe(true);
        expect(en.text.startsWith("Hi Ann,")).toBe(true);
        for (const t of [es.text, en.text, followMessage({ lang: "es", months: 0, nombre: "", interes: "carillas" }).text]) {
            expect(t).not.toMatch(/garant|sin dolor|perfecta|sin riesgos|número uno|guarantee/i);
        }
    });
});

describe("importación", () => {
    const today = "2026-12-24";
    it("lee comas, punto y coma, comillas y fechas día/mes/año", () => {
        expect(parseCsv('a;b\n"x;y";2')).toEqual([["a", "b"], ["x;y", "2"]]);
        const r = readImport("Nombre;Teléfono;Correo;Última visita\nAna;+52 998 555 0101;ana@example.com;14/03/2026\n", today);
        expect(r.errors).toEqual([]);
        expect(r.rows[0]).toMatchObject({ nombre: "Ana", ultimaVisita: "2026-03-14" });
    });
    it("marca filas con problemas y repetidos", () => {
        const r = readImport("nombre,whatsapp,correo,ultima visita\nSin fecha,+1 512 555 0100,,\nOk,+1 512 555 0101,,2026-01-01\nOk2,+1 512 555 0101,,2026-02-01\nFuturo,+1 512 555 0102,,2027-01-01\n,+1 512 555 0103,,2026-01-01\n", today);
        expect(r.rows.map((x) => x.nombre)).toEqual(["Ok"]);
        expect(r.errors.map((e) => e.line)).toEqual([2, 4, 5, 6]);
    });
    it("avisa si faltan columnas", () => {
        expect(readImport("nombre,whatsapp\nAna,+52 998 555 0101\n", today).missing).toEqual(["última visita"]);
    });
});
