# Núcleo de atendimento — reciclagem por WhatsApp

O primeiro usuário (o **gerador**: morador, zelador, comércio) é atendido por IA no WhatsApp da cooperativa. O núcleo usa o **Baileys** com o número próprio da cooperativa, então não há custo por mensagem. Um **servidor MCP** no mesmo processo deixa um agente ou painel consultar as regras, ver a fila humana e responder pelo mesmo número.

## O que o gerador consegue fazer

1. **Tirar dúvida de separação** por texto, áudio ou foto. A IA responde só com base nas regras e mostra o trecho da fonte.
2. **Pedir retirada.** Manda uma foto, a IA diz o que entendeu e o gerador confirma ou corrige. Depois informa volume, endereço e horário e recebe um protocolo (`RT-00001`).
3. **Falar com uma pessoa** a qualquer momento (`atendente` ou opção 3).

O consentimento (LGPD) é pedido no primeiro contato, antes de guardar qualquer coisa. `menu` volta ao início de qualquer etapa.

## Regras de desenho (cobradas em código)

| Regra | Onde |
| --- | --- |
| **Sem fonte, a IA não responde.** Se a busca não acha regra, a IA nem é chamada. Se a IA não cita uma regra que foi enviada a ela, a resposta é descartada. O trecho mostrado vem da base, não do texto da IA. Em todos esses casos a pergunta vai para a fila humana. | `src/ai/answer.ts` |
| **A IA só propõe o material.** O gerador confirma ou escolhe da lista antes de registrar. | `src/flows/gerador.ts` |
| **A IA não distribui carga.** Não existe ferramenta, nem no MCP, para escolher o catador. O pedido fica `aguardando_coordenador`. | `src/mcp/server.ts` |

## Como rodar

Requisitos: Node 20 ou superior e um celular com o WhatsApp da cooperativa.

```bash
npm install
cp .env.example .env     # preencha LLM_API_KEY e troque MCP_TOKEN
npm start                # mostra o QR no terminal
```

No celular: **Aparelhos conectados > Conectar aparelho** e leia o QR. A sessão fica em `data/auth`. Para trocar de número, apague essa pasta.

A IA usa qualquer API compatível com OpenAI (OpenAI, OpenRouter, Groq, Ollama...). Basta mudar `LLM_BASE_URL` e os modelos no `.env`. O áudio é transcrito pelo endpoint `/audio/transcriptions`.

## Servidor MCP

`POST http://localhost:3333/mcp` com `Authorization: Bearer <MCP_TOKEN>` (Streamable HTTP, sem sessão).

| Ferramenta | O que faz |
| --- | --- |
| `consultar_regras` | Busca na base de regras e devolve id, texto e fonte |
| `responder_duvida` | Mesma resposta do bot. Sem fonte, devolve `tipo: humano` |
| `listar_fila_humana` | Atendimentos que a IA não respondeu ou que pediram uma pessoa |
| `responder_fila_humana` | Envia a resposta da cooperativa pelo WhatsApp. `encerrar: true` devolve o gerador ao bot |
| `listar_retiradas` | Pedidos de retirada e status |
| `status_whatsapp` | Se o número está conectado |

Exemplo de configuração em um cliente MCP que aceita HTTP:

```json
{
  "mcpServers": {
    "nucleo-reciclagem": {
      "type": "http",
      "url": "http://localhost:3333/mcp",
      "headers": { "Authorization": "Bearer SEU_TOKEN" }
    }
  }
}
```

## Base de regras

`src/rules/regras.json` é uma **base de exemplo**. Antes de atender pessoas reais, troque cada regra pelo texto oficial do SLU-DF e coloque o link da página em `fonte`. A busca é por palavras-chave, e `MIN_RULE_SCORE` controla o quanto ela precisa casar para a IA poder responder.

## Estrutura

```
src/
  index.ts              liga WhatsApp, atendimento e MCP
  core.ts               peças compartilhadas (store, regras, IA)
  whatsapp/connection.ts  Baileys: QR, reconexão, leitura de texto/áudio/foto
  flows/gerador.ts      conversa do gerador (máquina de estados)
  ai/answer.ts          resposta com fonte obrigatória
  ai/classify.ts        classificação do material pela foto
  ai/llm.ts             cliente de API compatível com OpenAI
  rules/                base de regras e busca
  mcp/server.ts         servidor MCP
  store.ts              dados em JSON (data/db.json)
test/                   testes da regra de fonte e do fluxo
```

`npm test` roda os testes sem celular e sem chave de IA.

## Fora deste núcleo (próximos passos)

Fluxo do catador, painel do coordenador com a decisão de distribuição, comprovante em PDF e extrato por catador.
