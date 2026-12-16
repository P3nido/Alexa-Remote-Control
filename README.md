# Alexa Remote Control

Estudo de arquitetura para controlar um PC com Windows por voz através da Alexa. O comando segue o caminho **nuvem → MQTT → daemon local**, que executa a ação no computador.

Tudo roda **localmente**, contra uma nuvem simulada (*mock cloud*) criada no próprio projeto. Não há endpoints, client ids ou domínios de produção.

> 🚧 **Em desenvolvimento.** O fluxo completo já funciona localmente, mas novas funcionalidades ainda estão sendo adicionadas e partes da interface podem mudar.

## O que já funciona

- Comandos simulados da Alexa passando pelo mock cloud, pelo MQTT e pelo daemon local.
- Ações de energia (desligar, hibernar, suspender) em modo **dry-run** por padrão.
- Daemon sem interface e app desktop em Electron, com testes unitários e end-to-end.

## O que ainda não está pronto

- Comandos de tecla e atalho pela Alexa (retornam `NOT_IMPLEMENTED`).
- Integrações HomeKit e Matter (apenas esboços).

## Tecnologias

TypeScript · Node.js · Electron · React · MQTT (broker aedes) · Zod · Vitest

## Como rodar

Requisitos: **Node.js 22 ou superior**. O alvo principal é o Windows 10 x64.

```bash
npm install
```

1. Inicie a nuvem simulada (HTTP em `127.0.0.1:8790`, MQTT em `127.0.0.1:1884`):

   ```bash
   npm run mock-cloud
   ```

2. Em outro terminal, abra o app desktop:

   ```bash
   npm run desktop:dev
   ```

   Entre em **Account** com `demo@remoterelay.test` / `demo-password`. Em **Integrations > Amazon Alexa**, o status deve ficar `connected`.

3. Em um terceiro terminal, envie um comando simulado:

   ```bash
   npm run send-command -- --device <deviceId> --action power.turn_off
   ```

   O `deviceId` aparece na tela de integrações. A resposta mostra `executionStatus: dry_run`: nada é desligado de verdade.

> Para desligar o PC de verdade, defina `REMOTERELAY_POWER_DRY_RUN=0`. Por segurança, o padrão é sempre o dry-run.

## Testes

```bash
npm test               # testes unitários
npm run test:e2e       # testes end-to-end
npm run typecheck      # verificação de tipos
```

## Estrutura

| Pasta | Conteúdo |
|---|---|
| `packages/shared` | Contratos (Zod), constantes e textos |
| `packages/core` | Lógica de domínio: Alexa, MQTT, energia, políticas, configuração |
| `apps/mock-cloud` | Nuvem simulada: API REST e broker MQTT |
| `apps/daemon` | Serviço local sem interface |
| `apps/desktop` | App Electron (processo principal, preload e interface React) |
| `tests/e2e` | Testes end-to-end |

## Mais detalhes

- Arquitetura e contratos: [`docs/SPEC.md`](docs/SPEC.md)
- Comandos, revisão e notas de segurança: [`docs/REVIEW.md`](docs/REVIEW.md)
- Variáveis de ambiente: [`.env.example`](.env.example)
- Rodar o daemon como serviço do Windows: [`scripts/windows/README.md`](scripts/windows/README.md)

## Limites e segurança

- O daemon **nunca liga** o PC. Ligar exige um pacote Wake-on-LAN enviado por outro dispositivo.
- O bloqueio do app é só de interface, não é uma barreira de segurança.
