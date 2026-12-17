import { describe, expect, test } from "bun:test";
import { type DelegationEvent, readDelegations, summarizeDelegations } from "./delegations.js";
import { buildDashboard } from "./dashboard.js";

const desde = new Date("2026-12-15T00:00:00Z");
const e = (over: Partial<DelegationEvent>): DelegationEvent => ({ em: "2026-12-15T12:00:00Z", id: "a", evento: "criada", ...over });

describe("summarizeDelegations", () => {
  test("junta criada e decisão por id; acerto = aplicadas / decididas", () => {
    const r = summarizeDelegations(
      [
        e({ id: "a", nivel: "flash", teste: 0, custo: 0.02 }),
        e({ id: "b", nivel: "flash", teste: 1, custo: 0.03 }),
        e({ id: "c", nivel: "pro", teste: 0, custo: 0.1 }),
        e({ id: "d", nivel: "flash", teste: 0, custo: 0.01 }), // sem decisão ainda
        e({ id: "a", evento: "aplicada" }),
        e({ id: "b", evento: "descartada" }),
        e({ id: "c", evento: "aplicada" }),
      ],
      desde,
    );
    expect(r).toMatchObject({ total: 4, patches: 4, testeVerde: 3, aplicadas: 2, aplicadasComProva: 2, descartadas: 1, pendentes: 1 });
    expect(r.acerto).toBeCloseTo(2 / 3);
    expect(r.custo).toBeCloseTo(0.16);
    expect(r.custoPorAplicada).toBeCloseTo(0.08);
    expect(r.porNivel).toEqual([
      { nivel: "flash", patches: 3, aplicadas: 1, custo: expect.closeTo(0.06) },
      { nivel: "pro", patches: 1, aplicadas: 1, custo: 0.1 },
    ]);
  });

  test("patch aplicado sem teste verde conta como sem prova", () => {
    const r = summarizeDelegations([e({ id: "a" }), e({ id: "b", teste: 2 }), e({ id: "a", evento: "aplicada" }), e({ id: "b", evento: "aplicada" })], desde);
    expect(r.aplicadas).toBe(2);
    expect(r.aplicadasComProva).toBe(0);
  });

  test("vazia e falhou entram no total e no custo, mas não nos patches", () => {
    const r = summarizeDelegations([e({ id: "a", evento: "vazia", custo: 0.05 }), e({ id: "b", evento: "falhou" })], desde);
    expect(r).toMatchObject({ total: 2, patches: 0, vazias: 1, falhas: 1, acerto: null, custoPorAplicada: null });
    expect(r.custo).toBeCloseTo(0.05);
  });

  test("só conta o que começou na janela; a decisão de hoje de um patch antigo não entra", () => {
    const r = summarizeDelegations([e({ id: "old", em: "2026-12-01T12:00:00Z", teste: 0 }), e({ id: "old", evento: "aplicada" })], desde);
    expect(r.total).toBe(0);
    expect(r.aplicadas).toBe(0);
  });

  test("sem eventos: tudo zerado", () => {
    const r = summarizeDelegations([], desde);
    expect(r).toMatchObject({ total: 0, patches: 0, acerto: null, custoPorAplicada: null, porNivel: [] });
  });
});

describe("readDelegations", () => {
  test("arquivo ausente dá lista vazia", () => {
    expect(readDelegations("/nao/existe/delegacoes.jsonl")).toEqual([]);
  });
});

describe("dashboard", () => {
  test("hoje e 30 dias usam janelas diferentes", () => {
    const now = new Date("2026-12-15T15:00:00");
    const hoje = new Date("2026-12-15T12:00:00").toISOString();
    const antes = new Date("2026-12-01T12:00:00").toISOString();
    const p = buildDashboard([], [], 0, now, [e({ id: "a", em: hoje, teste: 0 }), e({ id: "b", em: antes, teste: 0 })]);
    expect(p.delegacoes.hoje.patches).toBe(1);
    expect(p.delegacoes.dias30.patches).toBe(2);
  });
});
