/**
 * Ponto de entrada do bot: `npm start` (ou iniciar.bat no Windows).
 */
import { criarBot } from './bot.js';
import { criarEntregas, verificarBloqueios } from './bloqueio.js';
import { criarCerebro } from './brain.js';
import { arquivosParaSemear, carregarConhecimento } from './conhecimento.js';
import { criarControleDePausa, criarPainel } from './painel.js';
import { criarAprendizado } from './aprendizado.js';
import { indexarDocumentos } from './documentos.js';
import { config, validarConfig } from './config.js';
import { criarNotificador } from './notify.js';
import Anthropic from '@anthropic-ai/sdk';
import { createClient } from '@supabase/supabase-js';
import { analisarClientes, horaDoResumo, diaDeBrasilia, montarEmail } from './clientes-para-agir.js';
import { criarSite } from './site.js';
import { sincronizarTabelasDoSite } from './simulacao.js';
import { criarStore } from './store.js';
import { dormir } from './util.js';
import { criarWhatsApp } from './whatsapp.js';
import { criarChecador } from './checagem-whatsapp.js';
import { prepararModelo } from './audio.js';

// A biblioteca de criptografia do WhatsApp imprime blocos enormes ("Removing old closed session...", com chaves)
// que enchiam o registro e escondiam as mensagens do bot. Esses avisos internos são descartados aqui.
const RUIDO_SIGNAL = /^(Removing old closed session|Closing session|Closing open session|Opening session|Migrating session)/;
for (const nivel of ['log', 'info']) {
  const original = console[nivel].bind(console);
  console[nivel] = (...args) => {
    if (typeof args[0] === 'string' && RUIDO_SIGNAL.test(args[0])) return;
    original(...args);
  };
}

const log = {
  info: (...a) => console.log(new Date().toLocaleTimeString('pt-BR'), ...a),
  warn: (...a) => console.warn(new Date().toLocaleTimeString('pt-BR'), ...a),
  error: (...a) => console.error(new Date().toLocaleTimeString('pt-BR'), ...a),
};

const faltando = validarConfig();
if (faltando.length) {
  log.error(`Faltam variáveis no arquivo .env: ${faltando.join(', ')}. Copie o .env.example para .env e preencha.`);
  process.exit(10); // 10 = precisa de ação sua; o iniciar.bat não reinicia sozinho
}

const controle = criarControleDePausa(config);
const parado = controle.parado;

const store = criarStore({ url: config.supabaseUrl, key: config.supabaseKey });
const site = criarSite({ siteUrl: config.siteUrl });
const notificar = criarNotificador({ resendKey: config.resendKey, para: config.emailAviso, log });
sincronizarTabelasDoSite({ log }); // VAU e Selic do site, para a simulação feita na conversa
const conhecimento = carregarConhecimento();
log.info(`Conhecimento carregado: ${conhecimento.arquivos.length ? conhecimento.arquivos.join(', ') : 'nenhum arquivo'}`);
let documentos = null;
try {
  documentos = await indexarDocumentos({ log });
  log.info(
    documentos.arquivos.length
      ? `Documentos indexados: ${documentos.arquivos.join(', ')} (${documentos.total} trechos)`
      : 'Documentos: nenhum arquivo na pasta "documentos" (opcional).'
  );
} catch (e) {
  log.warn(`Não consegui indexar a pasta documentos (o bot segue sem ela): ${e.message}`);
}
const aprendizadoIndice = { buscar: () => [], total: 0 }; // atualizado pelo painel a cada sincronização
const cerebro = criarCerebro({ apiKey: config.anthropicKey, modelo: config.modelo, config, conhecimento, documentos, aprendizado: aprendizadoIndice });

if (!config.modoTeste) prepararModelo(log); // baixa o modelo de transcrição de áudio na 1ª vez (em segundo plano)

// v69: registro das quedas do WhatsApp (as 20 últimas, em bot_estado.whatsapp_quedas) e aviso por e-mail ao Gabriel (no máximo 1 por hora).
async function registrarQueda({ codigo, motivo, detalhe = '' }) {
  try {
    const atual = JSON.parse((await store.lerEstado('whatsapp_quedas')) || '[]');
    const lista = [{ em: new Date().toISOString(), codigo, motivo, detalhe }, ...(Array.isArray(atual) ? atual : [])].slice(0, 20);
    await store.gravarEstado('whatsapp_quedas', JSON.stringify(lista));
  } catch (e) {
    log.warn(`[whatsapp] não consegui registrar a queda: ${e.message}`);
  }
}

async function avisarGabrielWhatsapp(caso, minutos = 0) {
  const ultimo = Date.parse((await store.lerEstado('whatsapp_ultimo_aviso').catch(() => null)) || '') || 0;
  if (Date.now() - ultimo < 60 * 60 * 1000) return false;
  await store.gravarEstado('whatsapp_ultimo_aviso', new Date().toISOString()).catch(() => {});
  if (caso === 'deslogado') {
    await notificar.enviar(
      'Lia: o WhatsApp foi desconectado, precisa ler o QR',
      '<p>A Lia foi desconectada do seu WhatsApp e não recebe nem manda mensagens.</p><p><strong>O que fazer:</strong> abra o Painel da Lia, clique em <strong>Conectar o WhatsApp</strong> e leia o QR code no celular (WhatsApp &gt; Aparelhos conectados &gt; Conectar um aparelho).</p>'
    );
  } else {
    await notificar.enviar(
      `Lia: WhatsApp fora do ar há ${minutos} minutos`,
      `<p>A Lia está ligada, mas o WhatsApp dela está desconectado há ${minutos} minutos, mesmo depois de reiniciar sozinha.</p><p><strong>O que fazer:</strong> abra o Painel da Lia e clique em <strong>Conectar o WhatsApp</strong>. Se aparecer o QR code, leia no celular (WhatsApp &gt; Aparelhos conectados &gt; Conectar um aparelho).</p>`
    );
  }
  return true;
}

let bot;
const entregas = criarEntregas({ store, log });
const wa = criarWhatsApp({
  pastaAuth: 'auth',
  log,
  modoTeste: config.modoTeste,
  aoReceber: (m) => bot.aoReceber(m),
  aoHumano: (m) => bot.aoHumano(m),
  aoNaoIdentificado: async ({ jid, texto, tipo }) => {
    log.warn(`[whatsapp] mensagem de contato não identificado (${jid}): ${tipo}`);
    await notificar.enviar(
      'Bot WhatsApp: mensagem que não consegui associar a um lead',
      `<p>Chegou uma mensagem (${tipo}) de um contato que o bot não conseguiu associar a nenhum lead: <em>${String(texto || '').slice(0, 300).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</em>. Veja no seu WhatsApp.</p>`
    );
  },
  aoIlegivel: async ({ telefone, jid, motivo }) => {
    await notificar.enviar(
      'Lia: chegou mensagem que o WhatsApp não deixou abrir',
      `<p>O contato <strong>${telefone || jid}</strong> mandou uma mensagem, mas o WhatsApp entregou ela embaralhada (${String(motivo).replace(/[&<>]/g, '')}) e não reenviou. A Lia não sabe o que a pessoa escreveu e não respondeu. Veja no seu WhatsApp e responda você, ou devolva a conversa para a Lia.</p>`
    );
  },
  aoQueda: (q) => registrarQueda(q),
  aoEntregue: (waId) => entregas.marcar(waId),
  aoFalhaAoLer: async ({ contato, texto, erro }) => {
    const esc = (t) => String(t || '').slice(0, 400).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    await notificar.enviar(
      `Lia: não consegui ler uma mensagem de ${contato}`,
      `<p>Chegou uma mensagem do número <strong>${esc(contato)}</strong> bem na hora em que a conexão com o WhatsApp caiu, e a Lia não conseguiu ler nem responder.</p>${texto ? `<p>Mensagem: <em>${esc(texto)}</em></p>` : ''}<p><strong>O que fazer:</strong> responda essa pessoa pelo seu WhatsApp. Detalhe técnico: ${esc(erro)}</p>`
    );
  },
  aoDeslogar: async () => {
    await avisarGabrielWhatsapp('deslogado').catch(() => {});
    process.exit(10);
  },
});

bot = criarBot({ store, wa, cerebro, site, notificar, config, log, parado });
const painel = criarPainel({ store, wa, bot, config, conhecimento, conhecimentoArquivos: arquivosParaSemear(), aprendizado: aprendizadoIndice, log, controle });
const aprendizado = criarAprendizado({ store, modelo: config.modelo, apiKey: config.anthropicKey, config, log });

async function principal() {
  log.info('Iniciando o bot de WhatsApp do Gabriel...');
  if (config.listaTeste.length) log.warn(`LISTA_TESTE ativa: o bot só fala com ${config.listaTeste.join(', ')}.`);
  if (config.modoTeste) log.warn('MODO_TESTE ativo: nenhuma mensagem será enviada de verdade.');
  await entregas.carregar();
  await wa.iniciar();
  // v75: guarda os tiques a cada minuto e, de hora em hora, procura quem bloqueou a Lia (2 dias com um tique só): card vai para Perdido.
  setInterval(() => entregas.salvar(), 60 * 1000);
  setInterval(() => {
    if (!controle.parado()) verificarBloqueios({ store, entregas, log, checarNumero: bot.checarNumero }).catch((e) => log.warn(`[bloqueio] ${e.message}`));
  }, 60 * 60 * 1000);
  // v69: vigia da conexão. Desconectado há mais de 3 min (sem ser "deslogado"): a Lia sai e o systemd religa (não pede QR).
  // Fora do ar há mais de 10 min (contando os religamentos): e-mail para o Gabriel.
  const foraDesde = Date.parse((await store.lerEstado('whatsapp_fora_desde').catch(() => null)) || '') || 0;
  let foraDesdeGravado = foraDesde;
  setInterval(async () => {
    try {
      if (wa.conectado()) {
        if (foraDesdeGravado) {
          foraDesdeGravado = 0;
          await store.gravarEstado('whatsapp_fora_desde', '');
        }
        return;
      }
      const desde = wa.desconectadoDesde() || Date.now();
      if (!foraDesdeGravado) {
        foraDesdeGravado = desde;
        await store.gravarEstado('whatsapp_fora_desde', new Date(desde).toISOString());
      }
      const minutosFora = Math.floor((Date.now() - foraDesdeGravado) / 60000);
      if (minutosFora >= 10) await avisarGabrielWhatsapp('fora', minutosFora);
      if (Date.now() - desde > 3 * 60 * 1000) {
        log.error(`[whatsapp] desconectado há mais de 3 minutos: saindo para o sistema religar a Lia.`);
        process.exit(1);
      }
    } catch (e) {
      log.warn(`[whatsapp] vigia da conexão: ${e.message}`);
    }
  }, 30 * 1000);
  // Ao ligar: responde quem escreveu e ficou sem resposta (ex.: mensagem que chegou enquanto a Lia reiniciava).
  setTimeout(() => {
    bot.retomarPendentes({ motivo: 'enquanto a Lia estava desligada' }).catch((e) => log.warn(`[bot] ${e.message}`));
  }, 30 * 1000);
  await painel.preparar(); // configurações e conhecimento vindos do CRM
  painel.iniciar();
  // v90: o site pergunta se o número digitado na calculadora tem WhatsApp (ver checagem-whatsapp.js).
  const checador = criarChecador({ store, wa, log });
  setInterval(() => {
    checador.processar().catch(() => {});
  }, 1500);
  // Aprendizado automático: a cada 5 min lê as conversas em que o Gabriel respondeu e que ficaram paradas.
  setInterval(() => {
    if (!controle.parado()) aprendizado.processarPendentes().catch((e) => log.warn(`[aprendizado] ${e.message}`));
  }, 5 * 60 * 1000);
  // Quadro do CRM: quem não respondeu à abertura em 24h vai para a coluna "Sem resposta".
  setInterval(() => {
    bot.marcarSemResposta(24).catch((e) => log.warn(`[funil] ${e.message}`));
    bot.processarFollowups().catch((e) => log.warn(`[acompanhamento] ${e.message}`));
    // v93 (Gabriel, 11/12): pedido de indicação automático DESLIGADO. Ele pede à mão (processarIndicacoes não é chamado).
    bot.processarReativacoes().catch((e) => log.warn(`[reativacao] ${e.message}`));
    bot.retomarPendentes({ minimoMs: 3 * 60 * 1000, motivo: '(rede de segurança)' }).catch((e) => log.warn(`[bot] ${e.message}`));
  }, 10 * 60 * 1000);
  // Lembretes da consultoria (24h e 1h antes), pós-consultoria e remarcação de quem faltou.
  setInterval(() => {
    bot.sincronizarCardsConsultorias().catch((e) => log.warn(`[funil] ${e.message}`));
    bot.processarConsultorias().catch((e) => log.warn(`[consultoria] ${e.message}`));
  }, 2 * 60 * 1000);
  // Resumo diário "Clientes para agir": às 8h (Brasília) a Lia lê as conversas e manda por e-mail quem precisa do Gabriel.
  let resumoRodando = false;
  setInterval(async () => {
    if (resumoRodando) return;
    resumoRodando = true;
    try {
      const agora = new Date();
      if (!horaDoResumo(agora, await store.lerEstado('resumo_clientes_dia'))) return;
      await store.gravarEstado('resumo_clientes_dia', diaDeBrasilia(agora)); // antes de rodar: nunca manda dois no mesmo dia
      const db = createClient(config.supabaseUrl, config.supabaseKey, { auth: { persistSession: false } });
      const r = await analisarClientes({ db, anthropic: new Anthropic({ apiKey: config.anthropicKey }), modelo: config.modelo, log });
      const { assunto, html } = montarEmail(r, agora);
      await notificar.enviar(assunto, html);
      log.info(`[clientes] resumo do dia enviado (${r.analisadas} conversas).`);
    } catch (e) {
      log.warn(`[clientes] ${e.message}`);
    } finally {
      resumoRodando = false;
    }
  }, 10 * 60 * 1000);
  log.info(`Painel do CRM ligado. Assistente: ${config.assistenteNome}.${config.ativo ? '' : ' (desligado pelo painel)'}`);

  let avisouParado = false;
  for (;;) {
    try {
      const motivo = controle.motivo();
      if (motivo) {
        if (!avisouParado) log.warn(`Bot PARADO (${motivo}). Nada será enviado.`);
        avisouParado = true;
      } else {
        if (avisouParado) {
          log.info('Bot voltou a funcionar.');
          await bot.retomarPendentes();
        }
        avisouParado = false;
        await bot.processarNovosEbooks().catch((e) => log.warn(`[ebook] ${e.message}`));
        await bot.processarNovosParceiros().catch((e) => log.warn(`[parceiro] ${e.message}`));
        await bot.processarNovosLeads();
      }
    } catch (e) {
      log.error('Erro no ciclo principal:', e.message);
    }
    await dormir(config.pollMs);
  }
}

process.on('unhandledRejection', (e) => log.error('Erro não tratado:', e?.message || e));
process.on('SIGINT', async () => {
  log.info('Encerrando...');
  bot.pararTimers();
  painel.parar();
  await wa.encerrar();
  process.exit(0);
});

principal().catch((e) => {
  log.error('Falha ao iniciar:', e);
  process.exit(1);
});
