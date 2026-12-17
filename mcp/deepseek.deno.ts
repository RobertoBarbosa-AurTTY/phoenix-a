import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1.0.13";
import { avisoUso, comFallback, ErroCota, falhasFlash, hashPedido } from "./deepseek.ts";

const agora = new Date("2026-12-17T20:00:00Z");
const uso = (chave: string, n: number) => Array.from({ length: n }, () => ({ em: "2026-12-17T10:00:00Z", chave }));

Deno.test("avisoUso: avisa quando o pago passa das grátis", () => {
  assert(avisoUso([...uso("pago", 5), ...uso("A", 1)], agora).includes("5 chamadas pagas contra 1 grátis"));
});

Deno.test("avisoUso: quieto com pouco uso, com as grátis em dia ou em outro dia", () => {
  assertEquals(avisoUso(uso("pago", 2), agora), "");
  assertEquals(avisoUso([...uso("pago", 4), ...uso("B", 4)], agora), "");
  assertEquals(avisoUso([{ em: "2026-12-16T10:00:00Z", chave: "pago" }, { em: "2026-12-16T10:00:00Z", chave: "pago" }, { em: "2026-12-16T10:00:00Z", chave: "pago" }], agora), "");
});

Deno.test("comFallback: usa a chave pedida quando ela responde", async () => {
  const r = await comFallback("A", (c) => Promise.resolve(`ok ${c}`));
  assertEquals(r, { saida: "ok A", chave: "A" });
});

Deno.test("comFallback: cota esgotada passa para a outra chave", async () => {
  const r = await comFallback("A", (c) => c === "A" ? Promise.reject(new ErroCota("cota A")) : Promise.resolve("ok B"));
  assertEquals(r, { saida: "ok B", chave: "B" });
});

Deno.test("comFallback: as duas sem cota viram um erro só", async () => {
  await assertRejects(() => comFallback("B", (c) => Promise.reject(new ErroCota(`cota ${c}`))), Error, "a chave A também");
});

Deno.test("comFallback: erro que não é de cota não troca de chave", async () => {
  let chamadas = 0;
  await assertRejects(() => comFallback("A", () => (chamadas++, Promise.reject(new Error("500")))), Error, "500");
  assertEquals(chamadas, 1);
});

const ev = (extra: Record<string, unknown>) => ({ em: "2026-12-17T19:00:00Z", nivel: "flash", projeto: "p", ...extra });

Deno.test("falhasFlash: conta falhou, vazia e teste que não passou", () => {
  const e = [ev({ evento: "falhou" }), ev({ evento: "vazia" }), ev({ evento: "criada", teste: 1 }), ev({ evento: "criada", teste: 0 }), ev({ evento: "criada" })];
  assertEquals(falhasFlash(e, "p", agora.getTime()), 3);
});

Deno.test("falhasFlash: ignora outro projeto, o nível pro e eventos com mais de 2 h", () => {
  const e = [ev({ evento: "falhou", projeto: "outro" }), ev({ evento: "falhou", nivel: "pro" }), ev({ evento: "falhou", em: "2026-12-17T16:00:00Z" })];
  assertEquals(falhasFlash(e, "p", agora.getTime()), 0);
});

Deno.test("hashPedido: igual para o mesmo pedido, diferente se algo muda", async () => {
  const a = await hashPedido("s", "pedido", 3000);
  assertEquals(a, await hashPedido("s", "pedido", 3000));
  assert(a !== await hashPedido("s", "pedido2", 3000));
  assert(a !== await hashPedido("outro", "pedido", 3000));
  assert(a !== await hashPedido("s", "pedido", 1000));
});
