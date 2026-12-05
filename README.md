# Núcleo de atendimento — reciclagem por WhatsApp

O primeiro usuário (o **gerador**: morador, zelador, comércio) é atendido por IA no WhatsApp da cooperativa. O núcleo usa o **Baileys** com o número próprio da cooperativa, então não há custo por mensagem. Um **servidor MCP** no mesmo processo deixa um agente ou painel consultar as regras, ver a fila humana e responder pelo mesmo número.

## O que o gerador consegue fazer

1. **Tirar dúvida de separação** por texto, áudio ou foto. A IA responde só com base nas regras e mostra o trecho da fonte.
2. **Pedir retirada.** Manda uma foto, a IA diz o que entendeu e o gerador confirma ou corrige. Depois informa volume, endereço e horário e recebe um protocolo (`RT-00001`).
3. **Falar com uma pessoa** a qualquer momento (`atendente` ou opção 3).
4. **Acompanhar o material** (`acompanhar` ou opção 4): recebe a trilha do protocolo no próprio WhatsApp, da coleta ao destino, com a parte dele no bag e no produto. Só vê os próprios protocolos.
5. **Descartar num ponto de entrega** (opção 5, ou o QR do container, que abre o WhatsApp com `DESCARTE PEV-…` escrito): manda a localização, que precisa estar dentro da cerca do container, e o código de barras da embalagem, que diz o tipo de plástico e o peso. Recebe um protocolo `DC-00001`.

Cada marco da cadeia chega por mensagem: coleta pesada, bag fechado, pellet e destino final, inclusive quando o destino é o aterro.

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

Com o processo no ar, o painel abre em **http://localhost:3333** e o QR aparece lá também, não só no terminal.

No celular: **Aparelhos conectados > Conectar aparelho** e leia o QR. A sessão fica em `data/auth`. Para trocar de número, apague essa pasta.

A IA usa qualquer API compatível com OpenAI (OpenAI, OpenRouter, Groq, Ollama...). Basta mudar `LLM_BASE_URL` e os modelos no `.env`. O áudio é transcrito pelo endpoint `/audio/transcriptions`.

## Painel web

Sobe junto com o bot, na mesma porta do MCP: **http://localhost:3333**. São nove telas.

| Tela | Para que serve |
| --- | --- |
| Demo de 4 min | O ciclo inteiro ao vivo, contra a API de verdade. Roteiro em [`docs/DEMO.md`](docs/DEMO.md) |
| Visão geral | Total de pedidos, gráfico dos últimos 12 meses, **para onde foi o material** e as empresas participantes |
| Simulador | Conversa com o bot pelo navegador, sem celular: texto e foto, do consentimento ao protocolo |
| Fila humana | Atendimentos que a IA não respondeu. Dá para responder e encerrar por ali |
| Retiradas | Pedidos com tipo, volume, endereço, janela e status. O coordenador registra a coleta com o peso e manda para a esteira |
| Cooperativa | Bags com tag RFID, a próxima etapa de cada um, o destino final, e os pontos de entrega com o QR do container |
| Regras | A base inteira e um campo para testar a busca e ver a pontuação de cada regra |
| Marketplace | O que o material virou, e o rastreio de um protocolo do pedido até o produto |
| Configurações | QR do WhatsApp, modelo de IA, porta do MCP e a lista de empresas parceiras |

A visão geral tem ainda duas fileiras de círculos: **Histórias de quem faz** (catadores e quem atende no WhatsApp, cada um abre um card com a história) e **Empresas participantes**. Ambas são base de exemplo — veja o aviso sobre as fotos mais abaixo.

O gráfico conta **pedidos de retirada por mês**, que é o que o núcleo mede hoje — não há peso em kg porque o volume é informado por faixa (`até 2 sacos`, `3 a 5 sacos`...), não pesado. O mês corrente aparece em outra cor por estar em andamento, e o botão **Ver os números em tabela** mostra a mesma série em texto.

Cada aba tem endereço próprio (`#demo`, `#visao`, `#simulador`, `#fila`, `#retiradas`, `#coop`, `#regras`, `#mercado`, `#config`), então dá para abrir direto numa tela e recarregar sem perder o lugar. Os ícones vêm do **Lucide por CDN**: sem internet o painel funciona igual, só fica sem os ícones.

O **simulador** é o jeito de testar o fluxo inteiro sem parear um celular e sem gastar chave de IA: as sessões dele usam o sufixo `@web.local`, ficam só na memória do processo e nunca saem pelo WhatsApp. Uma resposta da fila humana para uma sessão dessas aparece no próprio simulador; para um número real, vai pelo WhatsApp.

Sem `LLM_API_KEY`, o bot conecta e o simulador funciona: toda dúvida cai na fila humana, que é o comportamento esperado quando não há fonte.

### A cadeia: do WhatsApp ao destino final

```
Retirada RT-00001 ─┐                                                          ┌─ produto no DF (marketplace)
                   ├─ bag LT-0070 (PET, tag RFID) ─ triagem ─ lavagem ─ trituração ─ extrusão ─ pellet ─┼─ indústria (com UF: ficou ou saiu do DF)
Descarte DC-00001 ─┘                                                          └─ aterro (com motivo)
```

- **Coleta.** O coordenador marca a retirada como recolhida com o **peso da balança** (`POST /api/retiradas/:protocolo/coleta`). Retirada sem coleta não tem peso e não entra em bag.
- **Bag.** Na esteira, a retirada entra no bag aberto do material, e no plástico, da resina: PET, PEAD, PP… (`POST /api/retiradas/:protocolo/triagem`). Cada bag tem uma tag RFID. Na demonstração a tag é gerada; no piloto vem do leitor.
- **Etapas.** `POST /api/lotes/:id/eventos` avança uma etapa por vez, na ordem; pular etapa dá erro. Lavagem, trituração, extrusão e pellet são do plástico; os outros materiais saem enfardados. O pellet vai para um bag novo, com outra tag.
- **Cooperativa de entrada e saída.** Quem não registra o meio do processo (`processo: entrada_saida`) também participa: a trilha diz isso em vez de inventar etapas.
- **Destino.** `POST /api/lotes/:id/destino` com `industria` (empresa e UF), `marketplace` (um item do catálogo vira produto, com as unidades que cabem no peso do bag) ou `aterro` (motivo obrigatório).
- **Avisos.** Bag fechado, pellet e destino mandam mensagem a quem tem material no bag. Contatos de exemplo (`@exemplo.local`) nunca recebem nada; sessões do simulador recebem no navegador.

### Ponto de entrega: QR, cerca e código de barras

Os containers ficam em [`src/data/pontos.json`](src/data/pontos.json), cada um com coordenadas, raio da cerca, a resina que recebe e a tag RFID. O QR de cada um aparece na tela Cooperativa: com o WhatsApp pareado, ele abre a conversa com `DESCARTE PEV-…` pronto; sem número pareado, traz só o texto.

O descarte só é registrado se a localização estiver dentro da cerca, e ela vale por 15 minutos. O código de barras é procurado em [`src/data/embalagens.json`](src/data/embalagens.json), que dá o item, a resina e o peso em gramas; embalagem de outra resina é recusada naquele container. Quando a cooperativa recolhe o container (`POST /api/pontos/:id/coleta`, com o peso da balança), os descartes registrados entram no bag aberto daquela resina. É assim que a trilha consegue dizer "2 g dos 163 kg do bag".

> Pontos e embalagens são **exemplo**. Os códigos usam o prefixo GS1 200–299, reservado para uso interno, então não colidem com produto à venda. As coordenadas são aproximadas.

### Rastreio e comprovante

`GET /api/rastrear?protocolo=RT-00001` (ou `DC-00001`) devolve a trilha, a parte do gerador no bag e o **comprovante de contribuição** em cada produto. A mesma trilha sai pelo WhatsApp e pela ferramenta MCP `rastrear_pedido`. A conta está em [`src/rastreio.ts`](src/rastreio.ts) e tem teste próprio, porque é uma afirmação feita a um cidadão:

- a fração é sobre **todo** o material que entrou no produto, não sobre um fardo só;
- ninguém aparece contribuindo com **mais quilos do que entregou**;
- sem peso na balança não há comprovante.

### Para onde foi o material

`GET /api/destinos` soma o peso dos bags por destino: produto no DF, indústria no DF, **saiu do DF** (por UF) e **aterro**. É o número da visão geral e do fim da demo, e é o que sustenta a conversa de política pública, como exigir certificação de origem do plástico nas compras do governo. Com o seed, os números são de exemplo.

> O catálogo de produtos (`src/data/produtos.json`) é **exemplo**, e as fotos vêm do Wikimedia Commons sob CC BY ou CC BY-SA — não são peças desta cooperativa. Cada card mostra autor, licença e link dentro do modal. Troque por produtos e fotos reais antes de mostrar o painel para alguém de fora.

> **Antes de usar com gente de verdade:** o painel não tem senha, e o processo escuta em todas as interfaces da máquina, não só em `localhost`. Quem alcançar a porta 3333 na rede lê a fila (telefone e endereço dos geradores) e responde pelo número da cooperativa. Em demonstração, use uma rede em que você confia; antes de atender de verdade, ponha o painel atrás de autenticação ou escute só em `127.0.0.1`. O `/mcp` na mesma porta já exige `MCP_TOKEN`; o painel não.

## Demo de 4 minutos

Na tela **Demo de 4 min** o botão **Rodar sozinha** percorre o ciclo inteiro no tempo certo: pedido pelo WhatsApp, coleta pesada, bag com RFID, pellet, produto no marketplace, "acompanhar" no WhatsApp, descarte no ponto com QR e cerca, e o indicador de destino. Cada passo usa a API de verdade e grava no banco. O roteiro com o que falar em cada momento está em [`docs/DEMO.md`](docs/DEMO.md).

## Dados de exemplo para demonstrar

O painel vazio não mostra nada. Para encher com um ano de movimento fictício, **com o servidor parado**:

```bash
# pare o servidor primeiro
npm run seed            # recusa se data/db.json já existir
npm run seed -- --force # sobrescreve
npm start               # suba de novo
```

A ordem importa: o servidor carrega o banco inteiro na memória ao subir e o regrava ao sair, inclusive no `Ctrl+C`. Semear com ele no ar não adianta — ao parar, ele despeja o estado antigo por cima do seed. O `npm run seed` detecta um servidor na porta do MCP e recusa rodar, justamente para isso não acontecer.

São 12 contatos com sufixo `@exemplo.local`, cerca de 130 retiradas distribuídas em 12 meses, as dúvidas que foram para a fila e a cadeia inteira montada em cima disso: uns 50 fardos e os 9 produtos do catálogo, com datas que respeitam a ordem dos passos (o fardo fecha depois da coleta, a indústria vem semanas depois, o produto depois dela). **Nada disso vai para o WhatsApp** — são registros no JSON local, só para o painel ter o que mostrar. O gerador é determinístico: o mesmo comando sai igual toda vez. Apague `data/db.json` para zerar antes de atender gente de verdade.

As **empresas participantes** ficam em `src/data/empresas.json`, e também são exemplo. Troque pelas que de fato assinaram parceria antes de mostrar o painel para alguém de fora.

### Histórias de quem faz

A fileira de fotos na visão geral vem de `src/data/pessoas.json`, com as imagens em `src/web/img/pessoas/`. Clicar numa foto abre a história: papel, bairro, desde quando e uma frase.

> **As fotos são de banco de imagens** ([Pexels](https://www.pexels.com/license/), licença livre) e **não são pessoas desta cooperativa**. Os nomes e as frases são fictícios. O painel diz isso em dois lugares — uma etiqueta ao lado do título da seção e o crédito dentro de cada história — justamente para ninguém confundir com depoimento real.
>
> Para o piloto, troque por fotos de catadores de verdade **com consentimento por escrito**. O núcleo pede consentimento LGPD ao gerador antes de guardar o telefone dele; usar a imagem e a história de um catador sem o mesmo cuidado seria incoerente com o próprio desenho do produto.

## Servidor MCP

`POST http://localhost:3333/mcp` com `Authorization: Bearer <MCP_TOKEN>` (Streamable HTTP, sem sessão).

| Ferramenta | O que faz |
| --- | --- |
| `consultar_regras` | Busca na base de regras e devolve id, texto e fonte |
| `responder_duvida` | Mesma resposta do bot. Sem fonte, devolve `tipo: humano` |
| `listar_fila_humana` | Atendimentos que a IA não respondeu ou que pediram uma pessoa |
| `responder_fila_humana` | Envia a resposta da cooperativa pelo WhatsApp. `encerrar: true` devolve o gerador ao bot |
| `listar_retiradas` | Pedidos de retirada e status |
| `listar_produtos` | Produtos do marketplace e os fardos que entraram em cada um |
| `rastrear_pedido` | A cadeia de um protocolo: retirada → fardo → produto, com os quilos do gerador |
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
  config.ts             lê o .env
  core.ts               peças compartilhadas (store, regras, IA)
  whatsapp/connection.ts  Baileys: QR, reconexão, leitura de texto/áudio/foto
  flows/gerador.ts      conversa do gerador (máquina de estados)
  ai/answer.ts          resposta com fonte obrigatória
  ai/classify.ts        classificação do material pela foto
  ai/llm.ts             cliente de API compatível com OpenAI
  rules/                base de regras e busca
  data/empresas.json    empresas parceiras (base de exemplo)
  data/pessoas.json     histórias de catadores e atendentes (base de exemplo)
  data/produtos.json    catálogo do marketplace (base de exemplo)
  data/pontos.json      containers dos pontos de entrega (base de exemplo)
  data/embalagens.json  código de barras → item, resina e gramas (base de exemplo)
  pontos.ts             cerca (distância) e leitura de pontos e embalagens
  web/img/pessoas/      fotos das histórias (banco de imagens)
  web/img/produtos/     fotos dos produtos (Wikimedia Commons, CC BY / CC BY-SA)
  rastreio.ts           trilha do protocolo, avisos e rateio do comprovante
  mcp/server.ts         servidor MCP e HTTP (serve o painel na mesma porta)
  web/                  painel do coordenador e simulador de atendimento
  store.ts              dados em JSON (data/db.json)
scripts/seed.ts         popula data/db.json com dados de exemplo
test/                   testes da regra de fonte, do fluxo e da cadeia
docs/DEMO.md            roteiro da demo de 4 minutos
```

`npm test` roda os testes sem celular e sem chave de IA.

## Fora deste núcleo (próximos passos)

Fluxo do catador, a decisão de distribuição no painel (hoje a retirada para em `aguardando_coordenador` e ninguém atribui), autenticação do painel, comprovante em PDF e extrato por catador.

Da especificação maior do Flup, ainda fora daqui: leitor RFID de verdade (hoje a tag é gerada e a etapa é um clique no painel), ler o código de barras pela foto em vez de digitar os números, dividir uma retirada de plástico misto entre vários bags (hoje ela vai inteira para o bag da resina escolhida), encaminhar o pedido para o SLU ou para um parceiro especializado (pilha, eletrônico) conforme o material, e indicadores ESG por empresa e por condomínio.
