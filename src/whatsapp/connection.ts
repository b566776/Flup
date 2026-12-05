import makeWASocket, {
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  getContentType,
  isJidBroadcast,
  isJidGroup,
  normalizeMessageContent,
  useMultiFileAuthState,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import qrcode from 'qrcode-terminal';

/**
 * Núcleo do WhatsApp com Baileys: conecta, mostra o QR, reconecta sozinho e
 * entrega cada mensagem recebida já "lida" (texto, áudio ou imagem).
 * Número próprio da cooperativa, R$ 0 por mensagem.
 */

export interface MensagemRecebida {
  jid: string;
  texto?: string;
  audio?: { buffer: Buffer; mime: string };
  imagem?: { buffer: Buffer; mime: string };
  local?: { lat: number; lng: number };
}

export type AoReceber = (msg: MensagemRecebida) => Promise<void>;

const logger = pino({ level: process.env.LOG_LEVEL || 'warn' });

export class WhatsApp {
  private sock: WASocket | null = null;
  conectado = false;
  numero: string | null = null;
  ultimoQr: string | null = null;

  constructor(
    private pastaSessao: string,
    private aoReceber: AoReceber,
  ) {}

  async iniciar(): Promise<void> {
    const { state, saveCreds } = await useMultiFileAuthState(this.pastaSessao);
    const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));

    const sock = makeWASocket({
      auth: state,
      logger,
      ...(version ? { version } : {}),
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });
    this.sock = sock;

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        this.ultimoQr = qr;
        console.log('\nEscaneie o QR abaixo no WhatsApp da cooperativa (Aparelhos conectados > Conectar aparelho):\n');
        qrcode.generate(qr, { small: true });
      }
      if (connection === 'open') {
        this.conectado = true;
        this.ultimoQr = null;
        this.numero = sock.user?.id?.split(':')[0] ?? null;
        console.log(`WhatsApp conectado${this.numero ? ` como ${this.numero}` : ''}.`);
      }
      if (connection === 'close') {
        this.conectado = false;
        const codigo = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
        if (codigo === DisconnectReason.loggedOut) {
          console.error(`Sessão encerrada no celular. Apague a pasta ${this.pastaSessao} e rode de novo para ler outro QR.`);
          return;
        }
        console.warn(`Conexão caiu (código ${codigo ?? 'desconhecido'}). Reconectando...`);
        setTimeout(() => void this.iniciar(), 2000);
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const m of messages) {
        try {
          const lida = await this.ler(m);
          if (lida) await this.aoReceber(lida);
        } catch (err) {
          logger.error({ err }, 'falha ao tratar mensagem');
        }
      }
    });
  }

  private async ler(m: WAMessage): Promise<MensagemRecebida | null> {
    const jid = m.key.remoteJid;
    if (!jid || m.key.fromMe || isJidGroup(jid) || isJidBroadcast(jid)) return null;

    const conteudo = normalizeMessageContent(m.message);
    if (!conteudo) return null;
    const tipo = getContentType(conteudo);

    const baixar = async () =>
      (await downloadMediaMessage(m, 'buffer', {}, { logger, reuploadRequest: this.sock!.updateMediaMessage })) as Buffer;

    switch (tipo) {
      case 'conversation':
        return { jid, texto: conteudo.conversation ?? '' };
      case 'extendedTextMessage':
        return { jid, texto: conteudo.extendedTextMessage?.text ?? '' };
      case 'imageMessage':
        return {
          jid,
          texto: conteudo.imageMessage?.caption ?? undefined,
          imagem: { buffer: await baixar(), mime: conteudo.imageMessage?.mimetype ?? 'image/jpeg' },
        };
      case 'audioMessage':
        return { jid, audio: { buffer: await baixar(), mime: conteudo.audioMessage?.mimetype ?? 'audio/ogg' } };
      case 'locationMessage':
      case 'liveLocationMessage': {
        const l = conteudo.locationMessage ?? conteudo.liveLocationMessage;
        if (typeof l?.degreesLatitude !== 'number' || typeof l?.degreesLongitude !== 'number') return null;
        return { jid, local: { lat: l.degreesLatitude, lng: l.degreesLongitude } };
      }
      case 'buttonsResponseMessage':
        return { jid, texto: conteudo.buttonsResponseMessage?.selectedDisplayText ?? '' };
      case 'listResponseMessage':
        return { jid, texto: conteudo.listResponseMessage?.title ?? '' };
      default:
        return null;
    }
  }

  async digitando(jid: string): Promise<void> {
    await this.sock?.sendPresenceUpdate('composing', jid).catch(() => undefined);
  }

  async enviar(jid: string, texto: string): Promise<void> {
    if (!this.sock || !this.conectado) throw new Error('WhatsApp não está conectado');
    await this.sock.sendMessage(jid, { text: texto });
  }
}
