# Demo de 4 minutos: roteiro de quem apresenta

A demo roda sozinha no painel, em **Demo de 4 min** (`http://localhost:3333/#demo`). Cada passo chama a API de verdade e grava no banco: nada é vídeo nem animação montada. O celular no meio da tela é o simulador do WhatsApp, e a coluna da direita mostra o que o sistema registrou.

## Antes de entrar no palco

```bash
# com o servidor PARADO (ele regrava o banco ao sair e desfaria o seed)
npm run seed -- --force
npm start
```

1. Abra `http://localhost:3333/#demo` em tela cheia (F11).
2. **Rodar sozinha (4 min)** faz tudo no tempo certo. **Próximo passo** é para quem prefere comandar o ritmo.
3. Sem `LLM_API_KEY` a demo funciona igual: o pedido de coleta escolhe o material na lista em vez de ler a foto.
4. Para gravar um vídeo: inicie a gravação de tela (no Windows, `Win+G` ou OBS), clique em **Rodar sozinha** e espere o relógio chegar a 4:00.
5. Para repetir, clique em **Reiniciar**. Para a demo começar do mesmo estado, pare o servidor e rode o seed de novo.

## Os 4 minutos

| Tempo | Passo | O que aparece | O que falar |
| --- | --- | --- | --- |
| 0:00 | O problema | Roteiro e celular vazio | Hoje quem separa o reciclável não sabe o que acontece depois, e a cooperativa não tem como mostrar. O Giro liga as pontas pelo WhatsApp, sem app e sem hardware novo no celular. |
| 0:20 | Pedido de coleta | Conversa no celular até o protocolo `RT-…` | A IA separa dúvida de pedido. Dúvida só é respondida com fonte da base da cooperativa; sem fonte vai para uma pessoa. O pedido vira um protocolo, o código que acompanha o material até o fim. Quem busca é decisão do coordenador, nunca da IA. |
| 1:00 | Coleta e pesagem | Aviso "12 kg na balança" | Peso medido no galpão, não estimado pela foto. O morador fica sabendo na hora. |
| 1:20 | Esteira e bag | Bag de PET com tag RFID, fechado com algumas centenas de kg | Cada plástico vai para um super bag com tag: PET, PP, PEAD. A partir daqui o sistema sabe que os 12 kg desta casa estão dentro deste bag. |
| 1:45 | Processamento | Lavagem, trituração, extrusão, pellet com nova tag | Cada etapa é uma leitura da tag. O pellet sai em outro bag, e o histórico continua ligado ao protocolo. Cooperativa que só registra entrada e saída também entra: o rastreio mostra isso sem inventar etapas. |
| 2:10 | Destino: marketplace | "Seu material virou banco de praça" | Virou produto feito no DF, ligado ao bag e aos protocolos. Todo mundo que tem material no bag é avisado, inclusive quando o destino é o aterro. |
| 2:40 | "acompanhar" | Trilha completa no WhatsApp | O morador pergunta pelo próprio WhatsApp e vê a parte dele: 12 kg num bag de centenas. Só quem fez o pedido vê a trilha. |
| 3:00 | Ponto de entrega | QR, localização recusada longe, aceita no ponto, código de barras, `DC-…` | O QR do coletor de tampinhas abre o WhatsApp com a mensagem pronta. A localização prova que a pessoa está no ponto. O código de barras diz o que é e quanto pesa: uma tampinha de 2 g. Quando a cooperativa lê a tag do container, esses 2 g entram num bag de mais de 100 kg. |
| 3:40 | Para onde foi o material | Barra de destinos: produto no DF, indústria no DF, saiu do DF, aterro | O dado que ninguém mostra: quanto saiu do DF e quanto foi para o aterro. Com isso o cidadão cobra política pública, como exigir certificação de origem do plástico nas compras do governo. |
| 4:00 | Fim | "Ciclo fechado" | Do WhatsApp ao produto, e de volta ao WhatsApp. |

## Perguntas que costumam vir

**Os números são reais?** Não. O seed gera um ano de dados de exemplo, e o painel diz isso. O que é real é o fluxo: cada passo da demo passa pelas mesmas regras que valeriam em produção (ordem das etapas, cerca do ponto, peso só depois da coleta).

**E as tags RFID?** Na demo a tag é gerada pelo sistema. No piloto ela vem do leitor: o operador lê a tag com o celular e o painel registra a etapa daquele bag.

**Como a pessoa sabe que o descarte dela é dela?** O descarte em ponto exige localização dentro da cerca do container, vale por 15 minutos, e o código de barras precisa ser do plástico que aquele container recebe.

**E se for para o aterro?** O gerador recebe a mensagem com o motivo informado pela cooperativa, e o peso entra no indicador de destino. Esconder não ajuda ninguém a cobrar melhoria.
