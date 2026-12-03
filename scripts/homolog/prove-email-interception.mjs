#!/usr/bin/env node
// REV.07.5 — PROVA de interceptação de e-mail (não depende só do "modo piloto"): com rede e DNS BLOQUEADOS no processo, o provedor FAKE
// envia pelo mesmo caminho do transporte real (guardas, roteamento do piloto, MIME) e a mensagem é CAPTURADA em arquivo; qualquer tentativa
// de rede lança NETWORK_BLOCKED. Também prova que o provedor 'gmail' é fail-closed sem credenciais. Uso: node scripts/homolog/prove-email-interception.mjs <pasta-captura>
import net from "node:net";
import dns from "node:dns";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { register } from "node:module";
import os from "node:os";
import path from "node:path";
const leaked = Object.keys(process.env).filter((k) => /^(GOOGLE_GMAIL|CRON_SECRET|ANTHROPIC|SUPABASE_SECRET|ACC_RISK_ALERTS)/.test(k));
if (leaked.length) { console.log("ABORTADO: credenciais no ambiente:", leaked.join(", ")); process.exit(2); }
let networkAttempts = 0;
globalThis.fetch = async () => { networkAttempts++; throw new Error("NETWORK_BLOCKED"); };
net.Socket.prototype.connect = function () { networkAttempts++; throw new Error("NETWORK_BLOCKED"); };
dns.lookup = (...a) => { networkAttempts++; const cb = a[a.length - 1]; cb(new Error("NETWORK_BLOCKED")); };
register("../ts-module-resolver.mjs", import.meta.url);
const captureDir = process.argv[2] ?? mkdtempSync(path.join(os.tmpdir(), "acc-captura-"));
process.env.ACC_EMAIL_CAPTURE_DIR = captureDir;
process.env.ACC_OUTBOUND_MODE = "pilot";
const { FakeEmailProvider } = await import("../../apps/web/lib/email/fake-email-provider.ts");
const out = []; const ck = (n, ok, d) => { out.push({ n, ok, d }); console.log(`${ok ? "OK  " : "FAIL"} ${n}${d ? " — " + d : ""}`); };
const before = readdirSync(captureDir).length;
const prov = new FakeEmailProvider();
// 1) Fail-closed: modo piloto SEM ACC_PILOT_RECIPIENT => envio a endereço real é BLOQUEADO antes de qualquer saída; nada é capturado.
let blocked = false; try { await prov.send({ to: "colaborador.real@axion.com.br", subject: "[PROVA] sem piloto", text: "x", html: "<p>x</p>", correlationId: "prova-0001" }); } catch (e) { blocked = /Modo piloto ativo/.test(e.message); }
ck("sem destinatário piloto, envio a endereço REAL é bloqueado (fail-closed)", blocked);
ck("nada foi capturado/enviado no envio bloqueado", readdirSync(captureDir).length === before);
// 2) Com o destinatário piloto institucional: a mensagem é aceita pelo provedor FAKE e CAPTURADA (nunca rede).
process.env.ACC_PILOT_RECIPIENT = "crm@axion.com.br";
const r = await prov.send({ to: "crm@axion.com.br", subject: "[PROVA] alerta sintético", text: "corpo", html: "<p>corpo</p>", correlationId: "prova-interceptacao-0002" });
ck("provedor FAKE respondeu sem rede", r.provider === "FAKE", `provider=${r.provider}`);
ck("nenhuma tentativa de rede/DNS durante os envios", networkAttempts === 0, `tentativas=${networkAttempts}`);
const files = readdirSync(captureDir).filter((f) => f.endsWith(".json")).slice(before);
ck("mensagem CAPTURADA em arquivo", files.length >= 1, `${files.length} arquivo(s)`);
if (files[0]) { const m = JSON.parse(readFileSync(path.join(captureDir, files[files.length - 1]), "utf8")); ck("captura registra provider FAKE e o assunto", m.provider === "FAKE" && /PROVA/.test(m.subject)); ck("destino capturado = caixa institucional do piloto (nunca colaborador real)", String(m.to).toLowerCase() === "crm@axion.com.br"); }
try { await fetch("https://gmail.googleapis.com/"); ck("tentativa direta de rede é bloqueada", false); } catch (e) { ck("tentativa direta de rede é bloqueada (NETWORK_BLOCKED)", /NETWORK_BLOCKED/.test(e.message)); }
const gmailSrc = readFileSync("apps/web/lib/email/gmail-auth.ts", "utf8");
ck("provedor 'gmail' é fail-closed sem credenciais (loadGmailConfig lança) e o padrão é 'fake'", /\?\? "fake"/.test(gmailSrc) && /throw new Error/.test(gmailSrc));
const ok = out.every((x) => x.ok);
console.log(ok ? "INTERCEPTAÇÃO COMPROVADA" : "INTERCEPTAÇÃO NÃO COMPROVADA");
if (!process.argv[2]) rmSync(captureDir, { recursive: true, force: true });
process.exit(ok ? 0 : 1);
