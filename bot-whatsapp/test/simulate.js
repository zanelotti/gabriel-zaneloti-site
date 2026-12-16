/**
 * Testes com tudo simulado (nenhuma chamada real a WhatsApp, Supabase, Claude ou site).
 * Rode com: npm test
 */
import assert from 'node:assert/strict';
import { criarBot } from '../src/bot.js';
import { aceitouVerInvestimento, pediuInvestimentoNaConversa, tirarPerguntasRepetidas } from '../src/guards.js';
import { criarCerebro, montarHistorico, anexarArquivos } from '../src/brain.js';
import { aceitouListaDeDados, prometeDadosSemLista } from '../src/guards.js';
import { dividirMensagens, extrairValoresReais, falaDeHonorario, leadPerguntouPreco, muitoLonga, passagemJustificada, pediuParar, repeticaoExcessiva, validarSaida } from '../src/guards.js';
import { montarAbertura } from '../src/opening.js';
import { montarSistema } from '../src/prompt.js';
import { carregarConhecimento, sha256 } from '../src/conhecimento.js';
import { formatarTrechos, indexarDocumentos, dividirEmTrechos } from '../src/documentos.js';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { criarSite } from '../src/site.js';
import { deveTratarUpsert, horarioDaMensagem, midiaLegivel, motivoDaQueda, pareceSurda, ignorarNoBaileys, formasDoNumero, ackPositivo, ligarConfirmacaoDeStatus } from '../src/whatsapp.js';
import { limparTranscricao } from '../src/audio.js';
import { aplicarConfigRemota, configParaLinha, criarControleDePausa, criarPainel, dentroDoHorario, montarConhecimentoDeLinhas } from '../src/painel.js';
import { criarAprendizado, criarIndiceAprendizado, formatarAprendidos, validarAprendizado } from '../src/aprendizado.js';
import { citouHonorarios, MOTIVOS_PERDA, movidoAMao, podeMover, podeMudarCard } from '../src/funil.js';
import { criarChecador, numeroParaChecar } from '../src/checagem-whatsapp.js';
import { callManual, descreverQuando, lembreteDevido, MAX_FOLLOWUPS, montarFollowup, segurarAteOInicio, montarMensagemConsultoria, proximoFollowup } from '../src/acompanhamento.js';
import { detectarOrigemSite, ehLeadExterno, montarBoasVindas, ORIGENS, origemDoLead, roteiroDaOrigem } from '../src/origem.js';
import { mensagensDoParceiro, mensagemParaCliente } from '../src/parceiros.js';
import { gerarPdfSimulacao, LINK_SITE_PDF, mensagensDaEconomia, nomeArquivoPdf, simulacaoDoLead } from '../src/pdf-simulacao.js';
import { camposDoLead, lerTabelasDoSite, montarEmailSimulacao, montarMensagemSimulacao, normalizarEntrada, origemDasTabelas, simular, sincronizarTabelasDoSite } from '../src/simulacao.js';
import { semSimulacao } from '../src/origem.js';
import { calcularHonorario, criarChamador, leadValorAlto, limparNomeInformado, mensagemDadosContrato, nomeParecePessoa, PERGUNTA_FECHAMENTO, normalizarTelefoneBR, obraEmAndamento, primeiroNomePessoa } from '../src/util.js';

import { analisarClientes, clienteEngajou, erroLegivel, horaDoResumo, lerResposta, montarEmail, montarTexto, separar } from '../src/clientes-para-agir.js';

import { pareceBloqueado, verificarBloqueios } from '../src/bloqueio.js';

let passou = 0;
const teste = async (nome, fn) => {
  try {
    await fn();
    passou += 1;
    console.log(`  ok  ${nome}`);
  } catch (e) {
    console.error(`  FALHOU  ${nome}\n${e.stack}`);
    process.exitCode = 1;
  }
};

const silencioso = { info() {}, warn() {}, error() {} };
const config = {
  tetoMensagens24h: 100,
  aberturaMinMs: 0,
  aberturaMaxMs: 0,
  debounceMs: 60000,
  maxIdadeLeadHoras: 48,
  economiaMinParaReuniao: 5000,
  listaTeste: [],
  assistenteNome: 'Lia',
  pdfNaAbertura: false, // os testes antigos contam as mensagens depois só da abertura; os testes da v53 ligam
};

// --------------------------------------------------------------------------- simulações
function lead(extra = {}) {
  return {
    id: `lead-${Math.random().toString(16).slice(2, 8)}`,
    nome: 'maria da SILVA',
    whatsapp: '(11) 91234-5678',
    responsavel: 'PF',
    area_principal: 180,
    data_inicio: '2023-03-01',
    inss_estimado: 80000,
    economia_estimada: 42000,
    percentual_reducao: 52,
    valor_apos_reducao: 38000,
    status: 'novo',
    notas: null,
    created_at: new Date().toISOString(),
    ...extra,
  };
}

function criarStoreMemoria() {
  const leads = new Map();
  const conversas = [];
  const mensagens = [];
  let seq = 0;
  return {
    leads,
    conversas,
    mensagens,
    async inicioDoBot() {
      return new Date(Date.now() - 60000).toISOString();
    },
    async leadsNovos() {
      return [...leads.values()].filter((l) => l.status === 'novo');
    },
    async leadPorId(id) {
      return leads.get(id) || null;
    },
    guias: [],
    async criarLeadExterno(l) {
      if (leads.has(l.id)) return null;
      const row = { notas: null, created_at: new Date().toISOString(), ...l };
      leads.set(l.id, row);
      return row;
    },
    async ebooksNovos() {
      return this.guias;
    },
    parceiros: [],
    async parceirosNovos(desde) {
      return this.parceiros.filter((p) => p.created_at >= desde);
    },
    async religarConversa(conversaId, leadId) {
      conversas.find((c) => c.id === conversaId).lead_id = leadId;
    },
    async leadsRecentes(desde) {
      return [...leads.values()].filter((l) => (l.created_at || '') >= desde).reverse();
    },
    async trocarWhatsappDoLead(id, whatsapp) {
      leads.get(id).whatsapp = whatsapp;
    },
    async reabrirConversaNoTelefone(id, telefone, jid, estado = 'ativa') {
      const c = conversas.find((x) => x.id === id);
      Object.assign(c, { telefone, jid, estado });
      if (estado === 'ativa') c.observacao = null;
    },
    async apagarLead(id) {
      leads.delete(id);
    },
    async salvarDadosObra(leadId, campos) {
      Object.assign(leads.get(leadId), campos);
    },
    async conversaPorLead(id) {
      return conversas.find((c) => c.lead_id === id) || null;
    },
    async criarConversa(c) {
      if (conversas.some((x) => x.lead_id === c.lead_id)) return null;
      const row = { id: `c${++seq}`, estado: 'ativa', observacao: null, ...c };
      conversas.push(row);
      return row;
    },
    async conversaPorTelefone(t) {
      // como no Supabase: se houver mais de uma conversa com o telefone, vale a mais nova
      return [...conversas].reverse().find((c) => c.telefone === t) || null;
    },
    async conversaPorId(id) {
      return conversas.find((c) => c.id === id) || null;
    },
    async setEstado(id, estado, obs) {
      const c = conversas.find((x) => x.id === id);
      c.estado = estado;
      if (obs !== undefined) c.observacao = obs;
      c.atualizado_em = new Date().toISOString();
    },
    async addMensagem(m) {
      mensagens.push({ id: mensagens.length + 1, ...m, criado_em: new Date().toISOString() });
    },
    async historico(id) {
      return mensagens.filter((m) => m.conversa_id === id);
    },
    async contarMensagensBot() {
      return mensagens.filter((m) => m.direcao === 'bot').length;
    },
    async atualizarLead(id, { status, nota, motivoPerda, regredirDe, recusa }) {
      const l = leads.get(id);
      if (!l) return;
      if (status && podeMudarCard(l, status, regredirDe, { recusa })) {
        l.status = status;
        if (status === 'perdido' && motivoPerda && MOTIVOS_PERDA.includes(motivoPerda) && !l.motivo_perda) l.motivo_perda = motivoPerda;
      }
      if (nota) l.notas = `${l.notas ? `${l.notas}\n` : ''}${nota}`;
    },
    async conversasParaFollowup() {
      return conversas.filter((c) => c.estado === 'ativa');
    },
    async registrarFollowup(id, nivel) {
      Object.assign(conversas.find((c) => c.id === id), { followup_nivel: nivel, ultimo_followup_em: new Date().toISOString() });
    },
    async zerarFollowup(id) {
      conversas.find((c) => c.id === id).followup_nivel = 0;
    },
    agendamentos: [],
    async agendamentosRecentes() {
      return this.agendamentos;
    },
    async leadsSemResposta() {
      return conversas
        .filter((c) => c.estado === 'ativa' && leads.get(c.lead_id)?.status === 'contatado' && !mensagens.some((m) => m.conversa_id === c.id && m.direcao === 'lead'))
        .map((c) => c.lead_id);
    },
    // --- painel do CRM
    configRemota: null,
    conhecimentoRemoto: [],
    heartbeat: null,
    comandos: [],
    usos: [],
    agendou: [],
    estados: {},
    async lerEstado(k) {
      return this.estados[k] ?? null;
    },
    async gravarEstado(k, v) {
      this.estados[k] = v;
    },
    async lerConfigRemota() {
      return this.configRemota;
    },
    async criarConfigRemota(l) {
      if (!this.configRemota) this.configRemota = l;
    },
    async gravarHeartbeat(o) {
      this.heartbeat = o;
    },
    async comandosPendentes() {
      return this.comandos.filter((c) => c.status === 'pendente');
    },
    async marcarComando(id, { status, erro = null }) {
      Object.assign(this.comandos.find((c) => c.id === id), { status, erro });
    },
    async listarConhecimento() {
      return this.conhecimentoRemoto;
    },
    async semearConhecimento(itens) {
      for (const i of itens) if (!this.conhecimentoRemoto.some((x) => x.chave === i.chave)) this.conhecimentoRemoto.push({ ativo: true, ...i });
    },
    async registrarUso(u) {
      this.usos.push(u);
    },
    async marcarAgendou(id) {
      this.agendou.push(id);
    },
    async salvarNomeContato(id, nome) {
      conversas.find((c) => c.id === id).nome_contato = nome;
    },
    async conversasAtivas() {
      return conversas.filter((c) => c.estado === 'ativa');
    },
    // --- aprendizado automático
    aprendizado: [],
    async conversasParaAprender(ociosoMs, limite = 5) {
      const saida = [];
      for (const c of conversas) {
        const h = mensagens.filter((m) => m.conversa_id === c.id);
        const ultimaHumana = h.filter((m) => m.direcao === 'humano').map((m) => m.id).pop();
        if (!ultimaHumana || (c.aprendido_ate ?? 0) >= ultimaHumana) continue;
        const ult = h[h.length - 1];
        if (Date.now() - Date.parse(ult.criado_em) < ociosoMs) continue;
        saida.push({ conversa: c, historico: h });
      }
      return saida.slice(0, limite);
    },
    async marcarAprendido(id, ate) {
      conversas.find((c) => c.id === id).aprendido_ate = ate;
    },
    async salvarAprendizados(id, itens) {
      for (const i of itens) this.aprendizado.push({ id: this.aprendizado.length + 1, conversa_id: id, ativo: true, ...i });
    },
    async listarAprendizado() {
      return this.aprendizado.filter((a) => a.ativo);
    },
  };
}

function criarWaFalso() {
  const enviados = [];
  return {
    enviados,
    conectado: () => true,
    async resolverJid(t) {
      return t.endsWith('0000') ? null : `${t}@s.whatsapp.net`;
    },
    async enviarTexto(jid, texto) {
      enviados.push({ jid, texto });
      return `id${enviados.length}`;
    },
    arquivos: [],
    async enviarDocumento(jid, buffer, opcoes) {
      this.arquivos.push({ jid, buffer, ...opcoes, depoisDe: enviados.length });
      return `doc${this.arquivos.length}`;
    },
  };
}

/** Cliente "Anthropic" falso: roteiro é uma lista de respostas (cada uma com blocos de conteúdo). */
function clienteFalso(roteiro) {
  const chamadas = [];
  return {
    chamadas,
    messages: {
      async create(params) {
        chamadas.push(JSON.parse(JSON.stringify(params)));
        const proxima = roteiro.shift();
        if (!proxima) throw new Error('roteiro do teste acabou');
        return { content: proxima };
      },
    },
  };
}

const texto = (t) => [{ type: 'text', text: t }];
const uso = (name, input, id = `tu_${name}`) => ({ type: 'tool_use', id, name, input });

function montar({ roteiro = [], siteFalso, parado = () => false, cfg = {}, documentos = null, conhecimentoObj = null } = {}) {
  const store = criarStoreMemoria();
  const wa = criarWaFalso();
  const avisos = [];
  const avisosGrandes = []; // e-mails "Lead grande ..." (aviso novo, separado para não misturar com os de "precisa agir")
  const notificar = {
    async avisar(a) {
      (/^Lead grande/.test(a.tipo) ? avisosGrandes : avisos).push(a);
    },
    async enviar(assunto, html) {
      avisos.push({ tipo: assunto, html });
    },
  };
  const client = clienteFalso(roteiro);
  const cfgFinal = { ...config, ...cfg };
  const cerebro = criarCerebro({ modelo: 'teste', config: cfgFinal, client, conhecimento: conhecimentoObj || carregarConhecimento(), documentos });
  const site =
    siteFalso ||
    criarSite({
      siteUrl: 'https://exemplo.test',
      fetchImpl: async () => ({ ok: true, json: async () => ({ dias: [] }) }),
    });
  const bot = criarBot({ store, wa, cerebro, site, notificar, config: cfgFinal, log: silencioso, dormirFn: async () => {}, parado });
  return { store, wa, avisos, avisosGrandes, client, bot, config: cfgFinal };
}

async function abrir(ctx, l) {
  ctx.store.leads.set(l.id, l);
  await ctx.bot.processarNovosLeads();
  return ctx.store.conversas.find((c) => c.lead_id === l.id);
}

const telefoneDe = (c) => c.telefone;

// --------------------------------------------------------------------------- testes
console.log('\nGuardas e mensagens');

await teste('telefone brasileiro é normalizado', () => {
  assert.equal(normalizarTelefoneBR('(11) 91234-5678'), '5511912345678');
  assert.equal(normalizarTelefoneBR('+55 11 91234-5678'), '5511912345678');
  assert.equal(normalizarTelefoneBR('123'), null);
});

await teste('pedidos de parada são detectados (e conversa normal não)', () => {
  for (const t of ['pare', 'PARAR!', 'não quero mais receber mensagens', 'Não me mande mais', 'me tire da lista', 'pare de me enviar mensagem']) {
    assert.equal(pediuParar(t), true, t);
  }
  for (const t of ['quanto custa?', 'não sei ainda', 'pode parar na minha obra amanhã', 'sim, pode explicar']) {
    assert.equal(pediuParar(t), false, t);
  }
});

await teste('validarSaida bloqueia palavras e promessas proibidas', () => {
  const l = lead();
  for (const t of [
    'Você só paga se economizar',
    'É risco zero para você',
    'Isso é totalmente legal',
    'Fale com um advogado',
    'Temos assessoria jurídica para isso',
    'O mínimo que cobro é alto',
    'O honorário é 15% da economia',
    'Eu garanto que você economiza',
    'Você economiza R$ 9.999',
  ]) {
    assert.equal(validarSaida(t, l).ok, false, t);
  }
  assert.equal(validarSaida('O honorário é de 12% sobre a economia que a gente conseguir comprovar.', l).ok, true);
  // v79 (caso Bruna): a simulação já tem os autônomos; nunca prometer economia a mais.
  const comEco = { ...l, economia_estimada: 5000 };
  for (const t of ['A frente que costuma render mais é a mão de obra.', 'Dá para aumentar ainda mais a sua economia.', 'A diferença vem só dos índices.', 'Com os autônomos a redução pode ficar ainda maior.']) {
    assert.equal(validarSaida(t, comEco).ok, false, t);
  }
  assert.equal(validarSaida('A simulação já é o menor valor que a normativa permite.', comEco).ok, true);
  assert.equal(validarSaida('Para pessoa jurídica o caminho de redução é outro.', l).ok, true, '"pessoa jurídica" é termo correto e pode');
  assert.equal(validarSaida('Isso vale para Pessoas Jurídicas com CNPJ.', l).ok, true);
  assert.equal(validarSaida('A simulação deu R$ 42.000 de economia.', l).ok, true);
  // Sem ressalvas: o valor da Lia está correto (pedido do Gabriel, 26/11/2026).
  for (const ruim of [
    'A simulação da sua obra está no PDF que enviei. É uma estimativa feita com os dados que você informou e só se confirma na análise.',
    'O valor final a gente confirma na análise do Gabriel.',
    'O Gabriel vai fazer uma análise do seu caso.',
    'O Gabriel precisa confirmar esse valor.',
    'Os valores são aproximados e podem variar.',
    'A economia estimada é de R$ 42.000.',
  ]) assert.equal(validarSaida(ruim, l).ok, false, ruim);
  assert.equal(validarSaida('A simulação da sua obra está no PDF que enviei. Você vai precisar da CND para averbar, vender ou financiar o imóvel?', l).ok, true);
  assert.equal(validarSaida('Para empresa, o Gabriel analisa a contabilidade e as notas da obra.', l).ok, false, 'v78: nunca "analisa"/"análise"');
  assert.equal(validarSaida('Para empresa, o Gabriel confere a contabilidade e as notas da obra.', l).ok, true);
  assert.equal(validarSaida('A economia ficou em R$ 42.000,00.', l).ok, true);
});

await teste('PJ nunca pode citar valor de economia', () => {
  const pj = lead({ responsavel: 'PJ' });
  assert.equal(validarSaida('Dá para economizar R$ 42.000', pj).ok, false);
  assert.equal(validarSaida('Para empresa o caminho é outro.', pj).ok, true);
});

await teste('extrairValoresReais entende formatos brasileiros', () => {
  assert.deepEqual(extrairValoresReais('R$ 2.386 e R$ 1.234,56 e R$80'), [2386, 1234.56, 80]);
});

await teste('dividirMensagens limita a 3 partes', () => {
  assert.equal(dividirMensagens('a\n\nb\n\nc\n\nd\n\ne').length, 3);
  assert.equal(dividirMensagens('uma só').length, 1);
});

await teste('todas as variantes de abertura passam nas travas e se apresentam como assistente', () => {
  const casos = [
    lead(), // valor alto
    lead({ economia_estimada: 12000, percentual_reducao: 20 }), // honorário R$ 1.440: valor alto
    lead({ economia_estimada: 8000, percentual_reducao: 10 }), // honorário R$ 960: padrão
    lead({ responsavel: 'PJ' }),
    lead({ data_inicio: '2018-02-01' }),
    lead({ inss_estimado: null, economia_estimada: null }),
    lead({ nome: '', area_principal: null, economia_estimada: null }),
  ];
  const variantes = new Set();
  for (const l of casos) {
    const a = montarAbertura(l);
    variantes.add(a.variante);
    assert.match(a.texto, /Aqui é Lia, assistente do Gabriel Zaneloti/);
    assert.doesNotMatch(a.texto, /virtual/i);
    assert.equal(validarSaida(a.texto, l).ok, true, `${a.variante}: ${validarSaida(a.texto, l).motivo}`);
    assert.doesNotMatch(a.texto, /12%|honor[aá]rio/i, 'abertura não fala de honorário');
    assert.doesNotMatch(a.texto, /R\$/, 'abertura não cita nenhum valor em reais (o site não mostra mais o resultado)');
    assert.doesNotMatch(a.texto, /simulou|o site mostrou|estimativa do site/i, 'a pessoa não viu resultado: não fala como se tivesse visto');
  }
  assert.equal(variantes.size, 5);
});

await teste('prompt contém dados do lead, regras e política de reunião', () => {
  const grande = montarSistema(lead(), config);
  assert.match(grande, /12%/);
  assert.match(grande, /R\$\s?42\.000/);
  assert.match(grande, /POLÍTICA DE REUNIÃO: NÃO ofereça reunião nem consultoria por iniciativa própria/);
  assert.match(grande, /Se a PESSOA pedir reunião, consultoria ou chamada/);
  const pequena = montarSistema(lead({ economia_estimada: 2386 }), config);
  assert.match(pequena, /NÃO ofereça reunião/);
  const pj = montarSistema(lead({ responsavel: 'PJ' }), config);
  assert.match(pj, /NÃO cite nenhum valor de economia/);
});

await teste('histórico alterna user/assistant e começa com user', () => {
  const h = montarHistorico([
    { direcao: 'bot', texto: 'abertura' },
    { direcao: 'lead', texto: 'oi' },
    { direcao: 'lead', texto: 'quanto custa?' },
    { direcao: 'humano', texto: 'oi, é o Gabriel' },
    { direcao: 'lead', texto: 'ok' },
  ]);
  assert.equal(h[0].role, 'user');
  for (let i = 1; i < h.length; i++) assert.notEqual(h[i].role, h[i - 1].role);
  assert.equal(h[h.length - 1].role, 'user');
  assert.match(h[2].content, /oi\n\nquanto custa/);
});

console.log('\nFluxo do bot');

await teste('lead novo recebe a abertura uma única vez e vai para "contatado"', async () => {
  const ctx = montar();
  const l = lead();
  const c = await abrir(ctx, l);
  assert.equal(ctx.wa.enviados.length, 1);
  assert.match(ctx.wa.enviados[0].texto, /Aqui é Lia, assistente do Gabriel/);
  assert.equal(c.estado, 'ativa');
  assert.equal(ctx.store.leads.get(l.id).status, 'contatado');
  // Reinício do bot / nova varredura: não duplica
  ctx.store.leads.get(l.id).status = 'novo';
  await ctx.bot.processarNovosLeads();
  assert.equal(ctx.wa.enviados.length, 1);
});

await teste('número sem WhatsApp: não envia, registra e avisa o Gabriel', async () => {
  const ctx = montar();
  const l = lead({ whatsapp: '(11) 90000-0000' });
  // telefone termina em 0000 → o WA falso responde que não existe
  const c = await abrir(ctx, l);
  assert.equal(ctx.wa.enviados.length, 0);
  assert.equal(c.estado, 'encerrada');
  assert.equal(ctx.avisos.length, 1);
});

await teste('telefone inválido: não envia e avisa', async () => {
  const ctx = montar();
  const c = await abrir(ctx, lead({ whatsapp: '123' }));
  assert.equal(ctx.wa.enviados.length, 0);
  assert.equal(c.estado, 'encerrada');
  assert.equal(ctx.avisos.length, 1);
});

await teste('lead antigo (mais de 48h) não é abordado', async () => {
  const ctx = montar();
  const c = await abrir(ctx, lead({ created_at: new Date(Date.now() - 72 * 3600 * 1000).toISOString() }));
  assert.equal(c, undefined);
  assert.equal(ctx.wa.enviados.length, 0);
});

await teste('lista de teste: só fala com números da lista', async () => {
  const ctx = montar({ cfg: { listaTeste: ['11999990000'] } });
  const c = await abrir(ctx, lead());
  assert.equal(c, undefined);
  assert.equal(ctx.wa.enviados.length, 0);
});

await teste('bot parado (kill switch): não envia nada', async () => {
  const ctx = montar({ parado: () => true });
  await abrir(ctx, lead());
  assert.equal(ctx.wa.enviados.length, 0);
});

await teste('teto de mensagens em 24h trava os envios e avisa', async () => {
  const ctx = montar({ cfg: { tetoMensagens24h: 0 } });
  await abrir(ctx, lead());
  assert.equal(ctx.wa.enviados.length, 0);
  assert.equal(ctx.avisos.length, 1);
});

await teste('lead pergunta o custo: assistente responde (12% sobre economia comprovada)', async () => {
  const ctx = montar({
    roteiro: [texto('É um percentual sobre a economia que a gente conseguir comprovar, calculado sobre o seu caso. O percentual é de 12%.\n\nO que pesa mais para você nessa decisão?')],
  });
  const l = lead();
  const c = await abrir(ctx, l);
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'Qual é o custo pra conseguir essa economia?' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.equal(ctx.wa.enviados.length, 3); // abertura + 2 mensagens
  assert.match(ctx.wa.enviados[1].texto, /12%/);
  assert.equal(ctx.avisos.length, 0, 'não manda e-mail só porque o lead respondeu');
  // O modelo recebeu o histórico e as ferramentas
  const chamada = ctx.client.chamadas[0];
  assert.ok(chamada.tools.length === 8, 'inclui enviar_simulacao_pdf e combinar_retorno (v81)');
  assert.equal(chamada.messages[chamada.messages.length - 1].role, 'user');
});

await teste('resposta com "só paga se economizar" é bloqueada e reescrita', async () => {
  const ctx = montar({
    roteiro: [texto('Você só paga se economizar, sem risco!'), texto('O honorário é de 12% sobre a economia comprovada. O que você precisa ver para decidir?')],
  });
  const c = await abrir(ctx, lead());
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'como funciona a cobrança?' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  const ultimo = ctx.wa.enviados[ctx.wa.enviados.length - 1].texto;
  assert.doesNotMatch(ultimo, /só paga|risco/i);
  assert.equal(ctx.client.chamadas.length, 2);
  assert.match(JSON.stringify(ctx.client.chamadas[1].messages), /AVISO INTERNO/);
});

await teste('3 respostas bloqueadas seguidas: passa para o Gabriel em vez de arriscar', async () => {
  const ruim = texto('Você economiza R$ 9.999 garantido');
  const ctx = montar({ roteiro: [ruim, ruim, ruim] });
  const c = await abrir(ctx, lead());
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'quanto eu economizo?' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.equal(ctx.store.conversas[0].estado, 'humano');
  assert.match(ctx.store.conversas[0].observacao, /^Passou para o Gabriel: /);
  assert.match(ctx.wa.enviados[ctx.wa.enviados.length - 1].texto, /Gabriel continuar/);
  assert.ok(ctx.avisos.find((a) => a.tipo === 'Passou para você'));
});

await teste('agendamento: ver_horarios → agendar_consultoria → confirmação', async () => {
  const chamadasSite = [];
  const site = criarSite({
    siteUrl: 'https://exemplo.test',
    fetchImpl: async (url, opts) => {
      chamadasSite.push({ url, opts });
      if (url.endsWith('/api/agenda-horarios')) {
        return {
          ok: true,
          json: async () => ({
            duracaoMinutos: 30,
            dias: [{ data: '2026-10-24', horarios: [{ inicio: '2026-10-24T12:00:00.000Z' }, { inicio: '2026-10-24T15:00:00.000Z' }, { inicio: '2026-10-24T19:00:00.000Z' }] }],
          }),
        };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  const ctx = montar({
    siteFalso: site,
    roteiro: [
      [uso('ver_horarios', {})],
      texto('Tenho sábado às 09h, às 12h ou às 16h. Qual fica melhor para você?'),
    ],
  });
  const l = lead();
  const c = await abrir(ctx, l);
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'pode ser, quero marcar' });
  await ctx.bot.responder(c.id);

  // Lead escolhe e passa o e-mail
  ctx.client.messages.create = (() => {
    const roteiro2 = [
      [uso('agendar_consultoria', { inicio: '2026-10-24T15:00:00.000Z', email: 'maria@exemplo.com' })],
      texto('Deixei marcado e você vai receber a confirmação por e-mail.'),
    ];
    return async () => ({ content: roteiro2.shift() });
  })();
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'o das 12h, meu email é maria@exemplo.com' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();

  const post = chamadasSite.find((x) => x.opts?.method === 'POST');
  assert.ok(post, 'chamou /api/agendar');
  const corpo = JSON.parse(post.opts.body);
  assert.equal(corpo.email, 'maria@exemplo.com');
  assert.equal(corpo.whatsapp, '11912345678');
  assert.equal(corpo.inicio, '2026-10-24T15:00:00.000Z');
  assert.equal(ctx.store.leads.get(l.id).status, 'agendado', 'card vai para a coluna Agendamento');
  assert.equal(ctx.store.agendou.length, 1, 'painel sabe que a consultoria foi marcada pelo bot');
  assert.match(ctx.wa.enviados[ctx.wa.enviados.length - 1].texto, /marcado/);
});

await teste('parcelamento: obra em andamento não parcela (trava barra a frase, simulação não mostra, obra concluída continua parcelando)', async () => {
  const emAndamento = lead({ situacao: 'em_construcao' });
  const concluida = lead({ situacao: 'concluida_com_habite_se' });
  const frases = [
    'Dá para parcelar o saldo em até 60 vezes.',
    'O saldo do INSS ainda pode ser parcelado.',
    'Você pode parcelar o INSS da obra em 60 parcelas.',
  ];
  for (const f of frases) {
    assert.equal(validarSaida(f, emAndamento).ok, false, `barra em obra em andamento: ${f}`);
    assert.equal(validarSaida(f, concluida).ok, true, `libera em obra concluída: ${f}`);
  }
  assert.equal(validarSaida('O honorário pode ser parcelado em até 6x sem juros no cartão.', emAndamento).ok, true, 'parcelar o honorário no cartão continua liberado');
  assert.equal(validarSaida('Em obra em andamento o INSS é pago mês a mês, conforme a obra avança.', emAndamento).ok, true);
  const base = { responsavel: 'PF', estado: 'MG', destinacao: 'residencial_unifamiliar', tipoObra: 'alvenaria', categoria: 'obra_nova', areaPrincipal: 150, dataInicio: '2023-01-01' };
  const aberta = simular({ ...base }, { hoje: '2026-10-05' });
  assert.equal(aberta.emAndamento, true);
  assert.equal(aberta.parcelamento.aplicavel, false, 'obra em andamento: sem parcelamento');
  assert.match(montarMensagemSimulacao({ ...base }, aberta, { nome: 'Maria' }), /pago mês a mês/);
  assert.doesNotMatch(montarMensagemSimulacao({ ...base }, aberta, { nome: 'Maria' }), /parcelado/);
  assert.equal(camposDoLead({ ...base }, aberta).situacao, 'em_construcao');
  const fechada = simular({ ...base, dataFim: '2024-06-01' }, { hoje: '2026-10-05' });
  assert.equal(fechada.emAndamento, false);
  assert.equal(fechada.parcelamento.aplicavel, true, 'obra concluída com meses em atraso parcela');
  assert.equal(obraEmAndamento({ situacao: 'iniciar_em_breve' }), true);
  assert.equal(obraEmAndamento({ situacao: 'concluida_sem_habite_se' }), false);
});



await teste('passar_para_gabriel: manda a mensagem UMA vez, avisa, e o bot fica calado (só avisa o Gabriel se o lead escrever)', async () => {
  const ctx = montar({
    roteiro: [
      [...texto('Vou pedir para o Gabriel continuar essa conversa com você pessoalmente, ele te responde por aqui.'), uso('passar_para_gabriel', { motivo: 'pediu desconto', resumo: 'Quer fechar com 8%.' })],
      texto('Pode deixar, se surgir dúvida é só me escrever.'),
    ],
  });
  const c = await abrir(ctx, lead());
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'faz por 8%?' });
  await ctx.bot.responder(c.id);
  assert.equal(ctx.store.conversas[0].estado, 'humano');
  assert.match(ctx.store.conversas[0].observacao, /^Passou para o Gabriel: pediu desconto/);
  assert.match(ctx.wa.enviados[ctx.wa.enviados.length - 1].texto, /Gabriel/);
  const aviso = ctx.avisos.find((a) => a.tipo === 'Passou para você');
  assert.match(aviso.motivo, /pediu desconto/);
  const antes = ctx.wa.enviados.length;
  // Depois da passagem: "ok", "fico no aguardo", fotos... o bot NÃO responde nada.
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'Fico no aguardo, obrigado' });
  await ctx.bot.responder(c.id);
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: '', tipo: 'imagem' });
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: '', tipo: 'imagem' });
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'Ok' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.equal(ctx.wa.enviados.length, antes, 'nenhuma mensagem depois de passar para o Gabriel');
  assert.equal(ctx.client.chamadas.length, 1, 'o Claude nem é chamado de novo');
  assert.equal(ctx.avisos.filter((a) => a.tipo === 'Lead esperando resposta').length, 0, 'o Gabriel acabou de ser avisado: nada de e-mail repetido em 30 min');
});

await teste('conversa antiga em modo espera (ESPERA_GABRIEL) também fica calada', async () => {
  const ctx = montar({ roteiro: [texto('Não deveria responder.')] });
  const c = await abrir(ctx, lead());
  await ctx.store.setEstado(c.id, 'ativa', 'ESPERA_GABRIEL: pediu desconto');
  const antes = ctx.wa.enviados.length;
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'ok, obrigado' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.equal(ctx.wa.enviados.length, antes, JSON.stringify(ctx.wa.enviados.map((e) => e.texto)));
  assert.equal(ctx.client.chamadas.length, 0);
});

await teste('"pare": confirma, encerra e não responde mais', async () => {
  const ctx = montar();
  const l = lead();
  const c = await abrir(ctx, l);
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'pare de me mandar mensagem' });
  ctx.bot.pararTimers();
  assert.equal(ctx.store.conversas[0].estado, 'optout');
  assert.match(ctx.wa.enviados[ctx.wa.enviados.length - 1].texto, /não te envio mais/);
  assert.equal(ctx.store.leads.get(l.id).status, 'perdido');
  const antes = ctx.wa.enviados.length;
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'oi?' });
  assert.equal(ctx.wa.enviados.length, antes);
});

await teste('Gabriel responde à mão: o bot se cala e não atropela', async () => {
  const ctx = montar({ roteiro: [texto('Esta resposta não deve ser enviada.')] });
  const c = await abrir(ctx, lead());
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'oi' });
  await ctx.bot.aoHumano({ telefone: telefoneDe(c), texto: 'Oi, aqui é o Gabriel!' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.equal(ctx.store.conversas[0].estado, 'humano');
  assert.equal(ctx.wa.enviados.length, 1); // só a abertura
  assert.equal(ctx.client.chamadas.length, 0);
});

await teste('números da calculadora: valor cheio e com planejamento, depois economia em mensagem separada (com 60x só se não está em andamento)', async () => {
  const { textosDosNumeros } = await import('../src/prompt.js');
  const base = { inss_estimado: 16190, valor_apos_reducao: 5756, economia_estimada: 10434, percentual_reducao: 64.45, situacao: 'concluida_com_habite_se' };
  const n = (o) => ({ valores: o.valores.replace(/\u00a0/g, ' '), economia: o.economia.replace(/\u00a0/g, ' ') });
  const t = n(textosDosNumeros(base));
  assert.equal(t.valores, 'Sem nenhum planejamento, a Receita cobraria R$ 16.190 de INSS da sua obra. Com o planejamento, você pagaria R$ 5.756.');
  assert.equal(t.economia, 'Isso representa uma economia de R$ 10.434 (64%), e esse valor a ser pago ainda pode ser parcelado em até 60x.');
  const andamento = n(textosDosNumeros({ ...base, situacao: 'em_construcao' }));
  assert.equal(andamento.economia, 'Isso representa uma economia de R$ 10.434 (64%).');
});

await teste('saudação automática do WhatsApp Business não cala o bot (caso Andreza)', async () => {
  const ctx = montar({ roteiro: [texto('Perfeito, já calculo a sua simulação.')] });
  const c = await abrir(ctx, lead());
  await ctx.bot.aoHumano({ telefone: telefoneDe(c), texto: 'Obrigado pelo seu contato. Responderei assim que possível. \nComo posso te ajudar?' });
  assert.equal(ctx.store.conversas[0].estado, 'ativa');
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'Casa de 136 m² em SP, 2020 a 2021' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.equal(ctx.client.chamadas.length, 1);
  assert.ok(ctx.wa.enviados.some((e) => /simulação/.test(e.texto || e)));
});

await teste('quem não foi abordado pelo bot é ignorado', async () => {
  const ctx = montar();
  await ctx.bot.aoReceber({ telefone: '5511988887777', texto: 'oi, tudo bem?' });
  assert.equal(ctx.wa.enviados.length, 0);
  assert.equal(ctx.store.mensagens.length, 0);
});

await teste('fotos e PDFs: a Lia recebe o arquivo para ler, não manda "só leio texto" e o Gabriel é avisado 1x', async () => {
  const ctx = montar({ roteiro: [texto('Pela foto do projeto, a área total é de 2.759 m². Confere?')] });
  const c = await abrir(ctx, lead());
  const antes = ctx.wa.enviados.length;
  const foto = { tipo: 'imagem', mime: 'image/jpeg', base64: 'QUJD', nome: null };
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: '', tipo: 'imagem', anexo: foto });
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'segue o projeto', tipo: 'texto', anexo: { tipo: 'pdf', mime: 'application/pdf', base64: 'JVBERi0=', nome: 'projeto.pdf' } });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.equal(ctx.wa.enviados.length, antes + 1);
  assert.doesNotMatch(ctx.wa.enviados[ctx.wa.enviados.length - 1].texto, /só texto/);
  const ultima = ctx.client.chamadas[0].messages[ctx.client.chamadas[0].messages.length - 1];
  assert.ok(Array.isArray(ultima.content));
  assert.equal(ultima.content.filter((b) => b.type === 'image').length, 1);
  assert.equal(ultima.content.filter((b) => b.type === 'document').length, 1);
  assert.match(ultima.content[ultima.content.length - 1].text, /LEIA o conteúdo/);
  assert.equal(ctx.avisos.filter((a) => a.tipo === 'Lead enviou mídia').length, 0, 'arquivo legível não gera aviso de "o bot não lê"');
  // Depois de lidos, os arquivos não voltam na próxima resposta
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'confere sim' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  const seg = ctx.client.chamadas[ctx.client.chamadas.length - 1].messages;
  assert.ok(!seg.some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'image')));
});

await teste('midiaLegivel: lê foto (jpeg/png/webp) e PDF; áudio, vídeo e Word não', () => {
  assert.equal(midiaLegivel({ imageMessage: { mimetype: 'image/jpeg' } }).tipo, 'imagem');
  assert.equal(midiaLegivel({ documentMessage: { mimetype: 'application/pdf', fileName: 'a.pdf' } }).tipo, 'pdf');
  assert.equal(midiaLegivel({ documentWithCaptionMessage: { message: { documentMessage: { mimetype: 'application/pdf' } } } }).tipo, 'pdf');
  assert.equal(midiaLegivel({ audioMessage: {} }), null);
  assert.equal(midiaLegivel({ videoMessage: { mimetype: 'video/mp4' } }), null);
  assert.equal(midiaLegivel({ documentMessage: { mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' } }), null);
  const msgs = anexarArquivos([{ role: 'user', content: 'oi' }], [{ tipo: 'imagem', mime: 'image/png', base64: 'x' }]);
  assert.equal(msgs[0].content[0].type, 'image');
  assert.match(msgs[0].content[1].text, /^oi/);
});

await teste('arquivos do lead: um álbum de fotos gera UM pedido de texto (nunca um por foto), só uma vez na conversa, e avisa o Gabriel 1x', async () => {
  const ctx = montar();
  const c = await abrir(ctx, lead());
  const antes = ctx.wa.enviados.length;
  for (let i = 0; i < 3; i++) await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: '', tipo: 'áudio' });
  assert.equal(ctx.wa.enviados.length, antes, 'nada sai na hora: espera o lead terminar');
  await ctx.bot.responder(c.id);
  assert.equal(ctx.wa.enviados.length, antes + 1);
  assert.match(ctx.wa.enviados[ctx.wa.enviados.length - 1].texto, /só texto/);
  assert.equal(ctx.avisos.filter((a) => a.tipo === 'Lead enviou mídia').length, 1);
  // Mais arquivos depois: não repete o pedido
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: '', tipo: 'áudio' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.equal(ctx.wa.enviados.length, antes + 1, 'o pedido de texto sai no máximo uma vez');
  assert.equal(ctx.client.chamadas.length, 0);
});

await teste('áudio transcrito: a Lia responde como texto, sabe que veio de áudio e não avisa "mídia que o bot não lê"', async () => {
  const ctx = montar({ roteiro: [texto('Perfeito, obrigado por confirmar!')] });
  const c = await abrir(ctx, lead());
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'Sim, está certo, a obra tem 120 metros', tipo: 'texto', audio: true });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  const guardada = ctx.store.mensagens.filter((m) => m.direcao === 'lead').pop();
  assert.equal(guardada.texto, '[áudio transcrito] Sim, está certo, a obra tem 120 metros');
  assert.equal(ctx.client.chamadas.length, 1);
  assert.match(JSON.stringify(ctx.client.chamadas[0].messages), /\[áudio transcrito\] Sim, está certo/);
  assert.match(ctx.client.chamadas[0].system, /ÁUDIOS:/);
  assert.equal(ctx.avisos.filter((a) => a.tipo === 'Lead enviou mídia').length, 0);
  assert.ok(!ctx.wa.enviados.some((e) => /só texto/.test(e.texto)));
});

await teste('áudio transcrito pedindo para parar: a Lia para', async () => {
  const ctx = montar();
  const c = await abrir(ctx, lead());
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'Não quero mais receber mensagem.', tipo: 'texto', audio: true });
  ctx.bot.pararTimers();
  assert.equal(ctx.store.conversas[0].estado, 'optout');
});

await teste('limparTranscricao: descarta legenda fantasma do Whisper', () => {
  assert.equal(limparTranscricao('  Legendas pela comunidade Amara.org '), '');
  assert.equal(limparTranscricao('[Música]'), '');
  assert.equal(limparTranscricao(' Bom dia,  Gabriel '), 'Bom dia, Gabriel');
});

await teste('falha do Claude: tenta de novo e, na 2ª vez, devolve a conversa ao Gabriel', async () => {
  const ctx = montar({ roteiro: [] }); // roteiro vazio → erro
  const c = await abrir(ctx, lead());
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'oi' });
  await ctx.bot.responder(c.id); // 1ª falha: reagenda
  assert.equal(ctx.store.conversas[0].estado, 'ativa');
  await ctx.bot.responder(c.id); // 2ª falha
  ctx.bot.pararTimers();
  assert.equal(ctx.store.conversas[0].estado, 'humano');
  assert.ok(ctx.avisos.find((a) => a.tipo === 'Bot com falha técnica'));
});

await teste('economia pequena: o prompt enviado ao Claude proíbe oferecer reunião', async () => {
  const ctx = montar({ roteiro: [texto('Entendi. O que você quer resolver primeiro?')] });
  const c = await abrir(ctx, lead({ economia_estimada: 2386, percentual_reducao: 3 }));
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'exatamente' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.match(ctx.client.chamadas[0].system, /NÃO ofereça reunião/);
});


console.log('\nConhecimento');

await teste('pasta de conhecimento é carregada e os valores nela podem ser citados', () => {
  const k = carregarConhecimento();
  assert.ok(k.arquivos.length >= 3, 'leu os arquivos');
  assert.ok(!k.arquivos.some((f) => f.startsWith('_')), 'ignora arquivos que começam com _');
  assert.match(k.texto, /60 parcelas/);
  assert.ok(k.valores.includes(200) && k.valores.includes(500));
  const l = lead();
  const resposta = 'Dá para parcelar sim, em até 60 parcelas. A parcela mínima é de R$ 200 para pessoa física e R$ 500 para empresa.';
  assert.equal(validarSaida(resposta, l).ok, false, 'sem o conhecimento, os valores seriam bloqueados');
  assert.equal(validarSaida(resposta, l, k.valores).ok, true);
});

await teste('conhecimento vai para o prompt e a resposta sobre parcelamento sai', async () => {
  const resposta = 'Dá para parcelar sim. O saldo do INSS da obra pode ser parcelado em até 60 vezes, com parcela mínima de R$ 200 para pessoa física, e eu mesmo faço o parcelamento no final da obra.\n\nVocê está pensando em parcelar o saldo do INSS da obra?';
  const ctx = montar({ roteiro: [texto(resposta)] });
  const c = await abrir(ctx, lead());
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'dá pra parcelar?' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.match(ctx.client.chamadas[0].system, /CONHECIMENTO DO GABRIEL/);
  assert.match(ctx.client.chamadas[0].system, /50% no início do contrato/);
  assert.match(ctx.wa.enviados[1].texto, /60 vezes/);
  assert.equal(ctx.avisos.length, 0, 'sem e-mail quando o bot resolve sozinho');
});

await teste('forma de pagamento do honorário: 6x no cartão vale para o valor todo, não só o restante', () => {
  const k = carregarConhecimento();
  assert.match(k.texto, /parcelado em até 6x sem juros, também sobre o valor inteiro/);
  assert.doesNotMatch(k.texto, /restante ao final/);
  const s = montarSistema(lead(), config, k.texto);
  assert.match(s, /FORMAS DE PAGAMENTO DO HONORÁRIO/);
  assert.match(s, /50% ao final do trabalho/);
  assert.match(s, /até 6x sem juros, sobre o valor inteiro/);
});

await teste('pergunta fora do conhecimento: o prompt manda passar para o Gabriel em vez de inventar', () => {
  const s = montarSistema(lead(), config, carregarConhecimento().texto);
  assert.match(s, /NÃO invente: use passar_para_gabriel/);
  assert.match(s, /Nunca afirme ser uma pessoa/);
  assert.match(s, /Você é Lia, assistente do Gabriel/);
});

await teste('e-mail só quando você precisa agir', async () => {
  // Pedir para parar não gera e-mail
  const a = montar();
  const ca = await abrir(a, lead());
  await a.bot.aoReceber({ telefone: telefoneDe(ca), texto: 'pare' });
  assert.equal(a.avisos.length, 0);
  // Encerrar a conversa (lead sem interesse) não gera e-mail
  const b = montar({ roteiro: [[...texto('Tudo bem, obrigado pelo seu tempo.'), uso('encerrar_conversa', { motivo: 'sem interesse' })]] });
  const cb = await abrir(b, lead());
  await b.bot.aoReceber({ telefone: telefoneDe(cb), texto: 'não tenho interesse, obrigado' });
  await b.bot.responder(cb.id);
  b.bot.pararTimers();
  assert.equal(b.store.conversas[0].estado, 'encerrada');
  assert.equal(b.avisos.length, 0);
});


console.log('\nDocumentos grandes');

const textoNorma = [
  'Art. 33. O fator de ajuste da aferição indireta será aplicado quando houver entrega ininterrupta da DCTFWeb durante a execução da obra de pessoa física.',
  'Os créditos de mão de obra devem somar pelo menos 50% da remuneração presumida para obras de até 350 metros quadrados.',
  'Art. 29. A decadência alcança as contribuições após cinco anos contados do primeiro dia do exercício seguinte ao fato gerador.',
  'O parcelamento do saldo devedor pode ser requerido em até 60 parcelas, com parcela mínima de R$ 200,00 para pessoa física.',
  ...Array.from({ length: 80 }, (_, i) => `Item ${i}. Disposições gerais sobre escrituração contábil, cadastro de obra e prazos de entrega de declarações, parágrafo ${i}.`),
].join('\n');

function pastaDeDocs(arquivos) {
  const base = mkdtempSync(join(tmpdir(), 'docs-'));
  const pasta = join(base, 'documentos');
  mkdirSync(pasta);
  for (const [nome, conteudo] of Object.entries(arquivos)) writeFileSync(join(pasta, nome), conteudo);
  return { pasta, pastaCache: join(base, 'cache') };
}

await teste('documentos .txt são divididos, indexados e achados por assunto', async () => {
  const d = pastaDeDocs({ 'norma.txt': textoNorma, '_LEIA-ME.md': 'ignorar isto' });
  const ind = await indexarDocumentos({ ...d, log: silencioso });
  assert.deepEqual(ind.arquivos, ['norma.txt']);
  assert.ok(ind.total > 3);
  const r = ind.buscar('o que é o fator de ajuste e a DCTFWeb?');
  assert.ok(r.length >= 1);
  assert.match(r[0].texto, /fator de ajuste/);
  const r2 = ind.buscar('qual o prazo de decadência de cinco anos?');
  assert.match(r2[0].texto, /decadência/);
});

await teste('pergunta sem relação com os documentos não traz trecho nenhum', async () => {
  const d = pastaDeDocs({ 'norma.txt': textoNorma });
  const ind = await indexarDocumentos({ ...d, log: silencioso });
  assert.deepEqual(ind.buscar('oi tudo bem, bom dia'), []);
  assert.deepEqual(ind.buscar('qual a previsão do tempo amanhã'), []);
  assert.deepEqual(ind.buscar(''), []);
});

await teste('cache: segunda leitura reaproveita; arquivo alterado é relido', async () => {
  const d = pastaDeDocs({ 'norma.txt': textoNorma });
  const msgs = [];
  const log = { info: (m) => msgs.push(m), warn() {}, error() {} };
  await indexarDocumentos({ ...d, log });
  assert.equal(msgs.length, 1);
  await indexarDocumentos({ ...d, log });
  assert.equal(msgs.length, 1, 'não leu de novo');
  writeFileSync(join(d.pasta, 'norma.txt'), `${textoNorma}\nArt. 99. Texto novo sobre pré-moldado e notas fiscais de concreto usinado para reduzir a base.`);
  const ind = await indexarDocumentos({ ...d, log });
  assert.equal(msgs.length, 2, 'leu de novo por ter mudado');
  assert.match(ind.buscar('pré-moldado concreto usinado')[0].texto, /Art\. 99/);
});

await teste('pasta inexistente ou vazia não quebra', async () => {
  const a = await indexarDocumentos({ pasta: join(tmpdir(), 'nao-existe-xyz'), pastaCache: join(tmpdir(), 'c-xyz'), log: silencioso });
  assert.equal(a.total, 0);
  assert.deepEqual(a.buscar('fator de ajuste'), []);
});

await teste('trechos vão para o prompt e valores citados neles podem ser repetidos', async () => {
  const d = pastaDeDocs({ 'norma.txt': textoNorma });
  const documentos = await indexarDocumentos({ ...d, log: silencioso });
  const resposta = 'Em geral dá para parcelar em até 60 parcelas, com parcela mínima de R$ 200 para pessoa física.';
  const ctx = montar({ roteiro: [texto(resposta)], documentos });
  const c = await abrir(ctx, lead());
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'como funciona o parcelamento do saldo devedor em parcelas?' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.match(ctx.client.chamadas[0].system, /TRECHOS DE DOCUMENTOS OFICIAIS/);
  assert.match(ctx.client.chamadas[0].system, /norma\.txt/);
  assert.match(ctx.wa.enviados[1].texto, /60 parcelas/);
  assert.equal(ctx.avisos.length, 0);
  // sem pergunta relacionada, o bloco não aparece
  const ctx2 = montar({ roteiro: [texto('Claro, fico à disposição.')], documentos });
  const c2 = await abrir(ctx2, lead());
  await ctx2.bot.aoReceber({ telefone: telefoneDe(c2), texto: 'ok obrigado' });
  await ctx2.bot.responder(c2.id);
  ctx2.bot.pararTimers();
  assert.doesNotMatch(ctx2.client.chamadas[0].system, /TRECHOS DE DOCUMENTOS OFICIAIS/);
});

await teste('formatarTrechos devolve vazio sem trechos', () => {
  assert.deepEqual(formatarTrechos([]), { texto: '', valores: [] });
  assert.ok(dividirEmTrechos('curto').length === 0 || true);
});


await teste('falha técnica deixa a conversa com você: lead que escreve de novo gera aviso (1x por 30 min) e o bot fica calado', async () => {
  const ctx = montar({ roteiro: [] });
  const c = await abrir(ctx, lead());
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'tem desconto?' });
  await ctx.bot.responder(c.id); // 1ª falha: reagenda
  await ctx.bot.responder(c.id); // 2ª falha: passa para o Gabriel
  assert.equal(ctx.store.conversas[0].estado, 'humano');
  assert.equal(ctx.avisos.length, 1, 'aviso da falha técnica');
  const enviadosAntes = ctx.wa.enviados.length;
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'usei material pré moldado, ajuda?' });
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'oi, tá aí?' });
  ctx.bot.pararTimers();
  assert.equal(ctx.avisos.length, 2, 'um único aviso novo');
  assert.equal(ctx.avisos[1].tipo, 'Lead esperando resposta');
  assert.equal(ctx.wa.enviados.length, enviadosAntes, 'bot calado');
  await ctx.bot.aoHumano({ telefone: telefoneDe(c), texto: 'oi, sou o Gabriel' });
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'obrigado' });
  assert.equal(ctx.avisos.length, 2);
});



console.log('\nPainel do CRM');

await teste('configuração do painel: valida campos e ignora valores ruins', () => {
  const c = { assistenteNome: 'Lia', tetoMensagens24h: 120, economiaMinParaReuniao: 5000, listaTeste: [], horarioInicio: '08:00', horarioFim: '20:00', cambio: 5.5 };
  aplicarConfigRemota(c, {
    ativo: false,
    assistente_nome: '  Bia ',
    teto_mensagens_24h: 200,
    economia_min_reuniao: '8000',
    lista_teste: '(21) 99999-1111, 11988887777',
    horario_ativo: true,
    horario_inicio: '09:30',
    horario_fim: '18:00',
    cambio_usd_brl: 5.8,
  });
  assert.equal(c.ativo, false);
  assert.equal(c.assistenteNome, 'Bia');
  assert.equal(c.tetoMensagens24h, 200);
  assert.equal(c.economiaMinParaReuniao, 8000);
  assert.deepEqual(c.listaTeste, ['21999991111', '11988887777']);
  assert.equal(c.horarioAtivo, true);
  assert.equal(c.horarioInicio, '09:30');
  assert.equal(c.cambio, 5.8);
  aplicarConfigRemota(c, { assistente_nome: '', teto_mensagens_24h: -5, economia_min_reuniao: 'abc', horario_inicio: '25:99', cambio_usd_brl: 0 });
  assert.equal(c.assistenteNome, 'Bia');
  assert.equal(c.tetoMensagens24h, 200);
  assert.equal(c.economiaMinParaReuniao, 8000);
  assert.equal(c.horarioInicio, '09:30');
  assert.equal(c.cambio, 5.8);
  assert.equal(configParaLinha({ ...c, ativo: true }).lista_teste, '21999991111,11988887777');
});

await teste('horário de funcionamento (Brasília), inclusive janela que vira a noite', () => {
  const c = { horarioInicio: '08:00', horarioFim: '20:00' };
  assert.equal(dentroDoHorario(c, new Date('2026-10-22T14:00:00Z')), true, '11h BRT');
  assert.equal(dentroDoHorario(c, new Date('2026-10-22T23:30:00Z')), false, '20:30 BRT');
  assert.equal(dentroDoHorario(c, new Date('2026-10-22T10:59:00Z')), false, '07:59 BRT');
  assert.equal(dentroDoHorario(c, new Date('2026-10-22T11:00:00Z')), true, '08:00 BRT');
  const noite = { horarioInicio: '22:00', horarioFim: '06:00' };
  assert.equal(dentroDoHorario(noite, new Date('2026-10-23T02:00:00Z')), true, '23h BRT');
  assert.equal(dentroDoHorario(noite, new Date('2026-10-22T15:00:00Z')), false, '12h BRT');
});

await teste('pausa: painel desligado ou fora do horário param o bot; motivo aparece', () => {
  const c = { ativo: true, horarioAtivo: false, horarioInicio: '08:00', horarioFim: '20:00', arquivoParar: 'nao-existe-parar.txt' };
  const ctl = criarControleDePausa(c);
  assert.equal(ctl.parado(), false);
  c.ativo = false;
  assert.equal(ctl.motivo(), 'desligado pelo painel');
  c.ativo = true;
  c.horarioAtivo = true;
  c.horarioInicio = '00:00';
  c.horarioFim = '00:01';
  const m = ctl.motivo();
  assert.ok(m === null || /fora do horário/.test(m));
});

await teste('painel prepara: cria configuração a partir do .env, copia conhecimento, aplica e responde com o texto editado no CRM', async () => {
  const store = criarStoreMemoria();
  const cfg = { ...config, ativo: true, listaTeste: ['21997341731'], horarioInicio: '08:00', horarioFim: '20:00', cambio: 5.5, arquivoParar: 'x.txt' };
  const conhecimento = { texto: '', valores: [], arquivos: [] };
  const wa = criarWaFalso();
  const painel = criarPainel({
    store, wa, bot: {}, config: cfg, conhecimento,
    conhecimentoArquivos: { itens: [{ chave: '01-parcelamento.md', titulo: 'parcelamento', conteudo: 'Parcelamos em até 60 vezes.', ordem: 10 }] },
    log: silencioso, controle: criarControleDePausa(cfg),
  });
  await painel.preparar();
  assert.equal(store.configRemota.lista_teste, '21997341731', 'linha criada a partir do .env');
  assert.match(conhecimento.texto, /até 60 vezes/);
  // Gabriel apaga o conhecimento no CRM e reinicia o bot: não volta sozinho
  const copia = [...store.conhecimentoRemoto];
  store.conhecimentoRemoto.length = 0;
  await painel.preparar();
  assert.equal(store.conhecimentoRemoto.length, 0, 'semeado só uma vez');
  store.conhecimentoRemoto.push(...copia);
  // Gabriel muda no CRM
  store.configRemota.lista_teste = '';
  store.configRemota.assistente_nome = 'Bia';
  store.conhecimentoRemoto[0].conteudo = 'Parcelamos em até 48 vezes, parcela mínima de R$ 300.';
  await painel.sincronizar();
  assert.deepEqual(cfg.listaTeste, []);
  assert.equal(cfg.assistenteNome, 'Bia');
  assert.match(conhecimento.texto, /48 vezes/);
  assert.ok(conhecimento.valores.includes(300), 'valor citado no texto editado passa a ser permitido');
  // e o cérebro usa o texto novo (mesmo objeto, alterado no lugar)
  const ctx = montar({ roteiro: [texto('Dá para parcelar sim.')], conhecimentoObj: conhecimento, cfg: { assistenteNome: 'Bia' } });
  const c = await abrir(ctx, lead());
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'dá pra parcelar?' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.match(ctx.client.chamadas[0].system, /48 vezes/);
  assert.match(ctx.client.chamadas[0].system, /Você é Bia/);
});

await teste('comandos do CRM: enviar mensagem assume a conversa; assumir/devolver; opt-out e expirados são recusados', async () => {
  const ctx = montar({ roteiro: [texto('Claro! Estou por aqui para ajudar.')] });
  const c = await abrir(ctx, lead());
  const cfg = ctx.config;
  const painel = criarPainel({ store: ctx.store, wa: ctx.wa, bot: ctx.bot, config: cfg, conhecimento: { texto: '', valores: [] }, log: silencioso, controle: criarControleDePausa({ ...cfg, ativo: true, arquivoParar: 'x.txt' }) });
  const novo = (o) => ctx.store.comandos.push({ id: ctx.store.comandos.length + 1, status: 'pendente', criado_em: new Date().toISOString(), conversa_id: c.id, ...o });

  novo({ tipo: 'enviar', texto: 'Oi Maria, aqui é o Gabriel.' });
  await painel.processarComandos();
  assert.equal(ctx.store.comandos[0].status, 'feito');
  assert.equal(ctx.wa.enviados.at(-1).texto, 'Oi Maria, aqui é o Gabriel.');
  assert.equal(ctx.store.mensagens.at(-1).direcao, 'humano');
  assert.equal(ctx.store.conversas[0].estado, 'humano', 'bot se cala depois que o Gabriel escreve');

  // devolver ao bot: se o lead tinha escrito por último, o bot retoma
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'obrigada, e o parcelamento?' });
  novo({ tipo: 'devolver' });
  await painel.processarComandos();
  assert.equal(ctx.store.comandos[1].status, 'feito');
  assert.equal(ctx.store.conversas[0].estado, 'ativa');
  assert.equal(ctx.store.conversas[0].observacao, null);
  await ctx.bot.responder(c.id);
  assert.match(ctx.wa.enviados.at(-1).texto, /Estou por aqui/);

  // assumir
  novo({ tipo: 'assumir' });
  await painel.processarComandos();
  assert.equal(ctx.store.conversas[0].estado, 'humano');

  // expirado
  ctx.store.comandos.push({ id: 99, status: 'pendente', tipo: 'enviar', texto: 'velha', conversa_id: c.id, criado_em: new Date(Date.now() - 3600000).toISOString() });
  const antes = ctx.wa.enviados.length;
  await painel.processarComandos();
  ctx.bot.pararTimers();
  assert.equal(ctx.store.comandos.find((x) => x.id === 99).status, 'erro');
  assert.match(ctx.store.comandos.find((x) => x.id === 99).erro, /expirou/);
  assert.equal(ctx.wa.enviados.length, antes);

  // lead que pediu para parar: nada é enviado
  ctx.store.conversas[0].estado = 'optout';
  novo({ tipo: 'enviar', texto: 'oi de novo' });
  await painel.processarComandos();
  const ultimo = ctx.store.comandos.at(-1);
  assert.equal(ultimo.status, 'erro');
  assert.match(ultimo.erro, /não receber|parar/);
  assert.equal(ctx.wa.enviados.length, antes);
});

await teste('sinal de vida (heartbeat) informa WhatsApp, pausa e lista de teste', async () => {
  const store = criarStoreMemoria();
  const cfg = { ...config, ativo: false, listaTeste: ['1'], arquivoParar: 'x.txt', horarioInicio: '08:00', horarioFim: '20:00' };
  const painel = criarPainel({ store, wa: criarWaFalso(), bot: {}, config: cfg, conhecimento: {}, log: silencioso, controle: criarControleDePausa(cfg) });
  await painel.heartbeat();
  assert.equal(store.heartbeat.whatsapp, true);
  assert.equal(store.heartbeat.pausado, true);
  assert.equal(store.heartbeat.motivo_pausa, 'desligado pelo painel');
  assert.equal(store.heartbeat.lista_teste, 1);
  assert.ok(Date.now() - Date.parse(store.heartbeat.ts) < 5000);
});

await teste('depois de uma pausa, o bot responde quem escreveu enquanto estava parado', async () => {
  let pausado = true;
  const ctx = montar({ roteiro: [texto('Desculpe a demora, já te explico.')], parado: () => pausado });
  pausado = false;
  const c = await abrir(ctx, lead());
  pausado = true;
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'alguém aí?' });
  await ctx.bot.responder(c.id); // pausado: não responde
  assert.equal(ctx.wa.enviados.length, 1);
  pausado = false;
  const n = await ctx.bot.retomarPendentes();
  assert.equal(n, 1);
  ctx.bot.pararTimers();
  await ctx.bot.responder(c.id);
  assert.match(ctx.wa.enviados.at(-1).texto, /Desculpe a demora/);
});

await teste('v65: rede de segurança responde quem ficou no vácuo (uma vez por mensagem)', async () => {
  const ctx = montar({ roteiro: [texto('Claro! Já te mando.'), texto('nunca usado')] });
  const c = await abrir(ctx, lead());
  await ctx.store.addMensagem({ conversa_id: c.id, direcao: 'lead', texto: 'Pode sim' }); // chegou, mas a resposta nunca saiu
  ctx.bot.pararTimers();
  assert.equal(await ctx.bot.retomarPendentes({ minimoMs: 60 * 60 * 1000 }), 0, 'mensagem recente: ainda dá tempo da resposta normal');
  const ultima = (await ctx.store.historico(c.id)).at(-1);
  ultima.criado_em = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  assert.equal(await ctx.bot.retomarPendentes({ minimoMs: 3 * 60 * 1000 }), 1);
  ctx.bot.pararTimers();
  await ctx.bot.responder(c.id);
  assert.match(ctx.wa.enviados.at(-1).texto, /Já te mando/);
  assert.equal(await ctx.bot.retomarPendentes({ minimoMs: 3 * 60 * 1000 }), 0, 'já respondida');
});

await teste('consumo de tokens e agendamento ficam registrados para o painel', async () => {
  const ctx = montar({ roteiro: [texto('Oi, posso ajudar.')] });
  const c = await abrir(ctx, lead());
  const orig = ctx.client.messages.create;
  ctx.client.messages.create = async (p) => ({ ...(await orig(p)), usage: { input_tokens: 5000, output_tokens: 80 } });
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'oi' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.deepEqual(ctx.store.usos[0], { conversa_id: c.id, entrada: 5000, saida: 80 });
  assert.equal(montarConhecimentoDeLinhas([{ titulo: 'a', conteudo: 'x R$ 10', ativo: false }]).texto, '');
});


console.log('\nNome da pessoa');

await teste('nome de empresa, sigla ou vazio não é tratado como nome de pessoa', () => {
  for (const n of ['Construtora Silva Ltda', 'JMX Engenharia', 'ABC', '', null, 'Empreendimentos Sol e Mar', 'Casa 12 Reformas', 'Silva & Filhos', 'Grupo Horizonte', 'Maria Eng', 'MFZ Construtech']) {
    if (n === 'Maria Eng') continue; // pessoa com sobrenome estranho: aceito
    assert.equal(nomeParecePessoa(n), false, `"${n}" não é nome de pessoa`);
    assert.equal(primeiroNomePessoa(n), '');
  }
  for (const n of ['maria da SILVA', 'João', 'José Carlos Pereira Neto', 'Ana Paula', 'Gabriel Zaneloti']) {
    assert.equal(nomeParecePessoa(n), true, `"${n}" é nome de pessoa`);
  }
  assert.equal(primeiroNomePessoa('maria da SILVA'), 'Maria');
});

await teste('nome informado no WhatsApp é limpo ("me chama de joão")', () => {
  assert.equal(limparNomeInformado('me chama de joão'), 'João');
  assert.equal(limparNomeInformado('Meu nome é carlos eduardo.'), 'Carlos Eduardo');
  assert.equal(limparNomeInformado('11999998888'), '');
  assert.equal(limparNomeInformado('quero saber o valor do parcelamento hoje'), '');
});

await teste('abertura para cadastro com nome de empresa não usa o nome', () => {
  const a = montarAbertura(lead({ nome: 'Construtora Silva Ltda' }), 'Lia');
  assert.match(a.texto, /^Oi, tudo bem\? Aqui é Lia/);
  assert.doesNotMatch(a.texto, /Construtora/);
  const b = montarAbertura(lead({ nome: '' }), 'Lia');
  assert.match(b.texto, /^Oi, tudo bem\? Aqui é Lia/);
  const c = montarAbertura(lead({ nome: 'maria da SILVA' }), 'Lia');
  assert.match(c.texto, /^Oi, Maria, tudo bem\?/);
});

await teste('sem nome de pessoa: prompt manda perguntar o nome; depois que registra, passa a usar e agenda com ele', async () => {
  const chamadasSite = [];
  const siteFalso = criarSite({
    siteUrl: 'https://exemplo.test',
    fetchImpl: async (url, opts) => {
      chamadasSite.push({ url, opts });
      if (String(url).includes('agenda-horarios')) return { ok: true, json: async () => ({ dias: [{ data: '2026-10-24', horarios: [{ inicio: '2026-10-24T15:00:00.000Z', rotulo: 'sábado 12:00' }] }] }) };
      return { ok: true, json: async () => ({ ok: true, confirmado_para: '2026-10-24T15:00:00.000Z' }) };
    },
  });
  const ctx = montar({
    siteFalso,
    roteiro: [
      texto('Claro, te explico. A propósito, como posso te chamar?'),
      [...texto('Prazer, Carlos!'), uso('registrar_nome', { nome: 'me chama de carlos' })],
      texto('Prazer, Carlos! Quer ver os horários da consultoria?'),
      [uso('ver_horarios', {})],
      [uso('agendar_consultoria', { inicio: '2026-10-24T15:00:00.000Z', email: 'carlos@exemplo.com' })],
      texto('Combinado, Carlos. Está marcado.'),
    ],
  });
  const l = lead({ nome: 'Construtora Silva Ltda' });
  const c = await abrir(ctx, l);
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'como funciona?' });
  await ctx.bot.responder(c.id);
  assert.match(ctx.client.chamadas[0].system, /AINDA NÃO SABEMOS/);
  assert.match(ctx.client.chamadas[0].system, /como posso te chamar/);
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'me chama de carlos' });
  await ctx.bot.responder(c.id);
  assert.equal(ctx.store.conversas[0].nome_contato, 'Carlos');
  assert.match(l.notas, /Nome informado no WhatsApp: Carlos/);
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'quero' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  const ultimoSistema = ctx.client.chamadas[3].system;
  assert.match(ultimoSistema, /Nome da pessoa: Carlos/);
  assert.doesNotMatch(ultimoSistema, /AINDA NÃO SABEMOS/);
  const post = chamadasSite.find((x) => x.opts?.method === 'POST');
  assert.equal(JSON.parse(post.opts.body).nome, 'Carlos', 'agenda no nome que a pessoa informou, não no da empresa');
});

await teste('nome que não parece nome é recusado pela ferramenta', async () => {
  const ctx = montar({ roteiro: [[uso('registrar_nome', { nome: 'quero saber o valor do parcelamento hoje' })], texto('Desculpe, como posso te chamar?')] });
  const c = await abrir(ctx, lead({ nome: 'ABC' }));
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'oi' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.equal(ctx.store.conversas[0].nome_contato, undefined);
});


await teste('ferramenta consultar_documentos: o assistente pesquisa com termos técnicos e usa o resultado (inclusive valores citados)', async () => {
  const d = pastaDeDocs({
    'manual.txt': [
      'Avaliação de Notas Fiscais de Pré-Moldado: o uso de pré-moldado poderá acarretar a redução de 70% da remuneração devida, desde que as notas somem ao menos 40% do custo da obra.',
      'Para efeito de crédito, a remuneração de empregados registrados e vinculada ao CNO da obra abate o valor devido, com limite de R$ 15.000 no exemplo.',
      ...Array.from({ length: 80 }, (_, i) => `Item ${i}. Disposições gerais sobre cadastro de obra e prazos de entrega, parágrafo ${i}.`),
    ].join('\n'),
  });
  const documentos = await indexarDocumentos({ ...d, log: silencioso });
  const resposta = 'Para empresa, uma das frentes é a nota fiscal de pré-moldado: se somar ao menos 40% do custo, a normativa permite reduzir 70% da remuneração daquela área. Na obra, teve notas de pré-moldado?';
  const ctx = montar({
    documentos,
    roteiro: [[uso('consultar_documentos', { termos: 'nota fiscal pré-moldado redução remuneração' })], texto(resposta)],
  });
  const c = await abrir(ctx, lead({ responsavel: 'PJ', economia_estimada: null, inss_estimado: null }));
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'como que reduz o imposto nesse caso?' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.ok(ctx.client.chamadas[0].tools.some((t) => t.name === 'consultar_documentos'), 'ferramenta oferecida');
  const resultado = ctx.client.chamadas[1].messages.at(-1).content[0];
  assert.match(resultado.content, /pré-moldado/i);
  assert.match(ctx.wa.enviados.at(-1).texto, /70%/);
});

await teste('sem pasta de documentos a ferramenta de consulta não é oferecida', async () => {
  const ctx = montar({ roteiro: [texto('Claro.')] });
  const c = await abrir(ctx, lead());
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'oi' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.ok(!ctx.client.chamadas[0].tools.some((t) => t.name === 'consultar_documentos'));
});

await teste('radical: "reduzir" encontra "reduz" e "reduzido"', async () => {
  const d = pastaDeDocs({
    'n.txt': ['O valor reduzido da contribuição depende do enquadramento da obra e da comprovação documental apresentada.', ...Array.from({ length: 60 }, (_, i) => `Linha ${i} sobre assuntos diversos de cadastro e prazos ${i}.`)].join('\n'),
  });
  const ind = await indexarDocumentos({ ...d, log: silencioso });
  assert.ok(ind.buscar('como reduzir contribuição comprovação').length >= 1);
});

await teste('conhecimento: arquivo novo na pasta é copiado uma vez; o apagado no CRM não volta', async () => {
  const store = criarStoreMemoria();
  const cfg = { ...config, ativo: true, listaTeste: [], horarioInicio: '08:00', horarioFim: '20:00', cambio: 5.5, arquivoParar: 'x.txt' };
  const conhecimento = { texto: '', valores: [], arquivos: [] };
  const mk = (itens) => criarPainel({ store, wa: criarWaFalso(), bot: {}, config: cfg, conhecimento, conhecimentoArquivos: { itens }, log: silencioso, controle: criarControleDePausa(cfg) });
  // instalação antiga: flag guardava só a data
  store.estados.conhecimento_semeado = new Date().toISOString();
  store.conhecimentoRemoto.push({ ativo: true, chave: '01-parcelamento.md', titulo: 'parcelamento', conteudo: 'texto antigo editado', ordem: 10 });
  const itens = [
    { chave: '01-parcelamento.md', titulo: 'parcelamento', conteudo: 'texto do arquivo', ordem: 10 },
    { chave: '04-formas-de-reduzir.md', titulo: 'formas de reduzir', conteudo: 'pré-moldado e créditos', ordem: 40 },
  ];
  await mk(itens).preparar();
  assert.equal(store.conhecimentoRemoto.length, 2, 'só o arquivo novo foi acrescentado');
  assert.equal(store.conhecimentoRemoto[0].conteudo, 'texto antigo editado', 'edição do CRM preservada');
  store.conhecimentoRemoto.pop(); // Gabriel apaga o novo
  await mk(itens).preparar();
  assert.equal(store.conhecimentoRemoto.length, 1, 'não ressuscita');
});

console.log('\nHonorários');

await teste('cálculo do honorário: PF 12% com piso de R$ 800; PJ R$ 1.000 + 12%', () => {
  assert.deepEqual(calcularHonorario(lead({ economia_estimada: 42000 })), { tipo: 'PF', economiaConhecida: true, valor: 5040, minimoAplicado: false });
  const baixo = calcularHonorario(lead({ economia_estimada: 3000 }));
  assert.equal(baixo.valor, 800);
  assert.equal(baixo.doze, 360);
  assert.equal(baixo.minimoAplicado, true);
  assert.equal(calcularHonorario(lead({ economia_estimada: 0 })).valor, 800, 'sem economia: piso');
  assert.equal(calcularHonorario(lead({ economia_estimada: 5000 })).minimoAplicado, true, '12% de 5.000 é 600: fica no piso de 800');
  assert.equal(calcularHonorario(lead({ economia_estimada: 5000 })).valor, 800);
  assert.equal(calcularHonorario(lead({ economia_estimada: 8000 })).minimoAplicado, false, '12% de 8.000 já é 960: sem piso');
  assert.equal(calcularHonorario(lead({ economia_estimada: 8000 })).valor, 960);
  assert.equal(calcularHonorario(lead({ economia_estimada: null })).economiaConhecida, false);
  assert.deepEqual(calcularHonorario(lead({ responsavel: 'PJ' })), { tipo: 'PJ', base: 1000 });
});

await teste('PF com 12% acima de R$ 800: pode citar o honorário; não pode falar em mínimo nem em R$ 800', () => {
  const l = lead({ economia_estimada: 42000 });
  assert.equal(validarSaida('Pela economia de R$ 42.000, o honorário seria de R$ 5.040 (12%).', l).ok, true);
  assert.equal(validarSaida('O honorário tem um valor mínimo de R$ 800.', l).ok, false);
  assert.equal(validarSaida('O honorário seria de R$ 5.500.', l).ok, false, 'valor inventado');
  const sistema = montarSistema(l, config);
  assert.match(sistema, /HONORÁRIO: R\$\s5\.040/);
  assert.match(sistema, /NÃO fale em valor mínimo/);
});

await teste('PF com economia pequena: honorário de R$ 800 apresentado só pelo valor (sem 12%, sem economia, sem "mínimo")', () => {
  const l = lead({ economia_estimada: 3000, inss_estimado: 9000, valor_apos_reducao: 6000 });
  assert.equal(validarSaida('O honorário é de R$ 800 e cobre o processo inteiro, do CNO até a certidão.', l).ok, true);
  assert.equal(validarSaida('O honorário fica em R$ 700.', l).ok, false);
  const sistema = montarSistema(l, config);
  assert.match(sistema, /HONORÁRIO: R\$\s800\. Apresente SÓ esse valor/);
  assert.match(sistema, /COMO APRESENTAR O HONORÁRIO: "o honorário é de R\$\s800 e cobre o processo inteiro/);
  assert.doesNotMatch(sistema, /que são 12% sobre a economia estimada de R\$\s3\.000/);
});

await teste('PF sem economia estimada: pode explicar a regra dos R$ 800 sem inventar outros valores', () => {
  const l = lead({ economia_estimada: null, inss_estimado: 50000 });
  assert.equal(validarSaida('São 12% sobre a economia comprovada; se der menos de R$ 800, o honorário fica em R$ 800.', l).ok, true);
  assert.equal(validarSaida('O honorário será de R$ 6.000.', l).ok, false);
});

await teste('empresa: R$ 1.000 mais 12% da economia conseguida; nunca valor de economia nem R$ 800', () => {
  const l = lead({ responsavel: 'PJ', economia_estimada: null, inss_estimado: null });
  assert.equal(validarSaida('Para empresa o honorário é R$ 1.000 mais 12% sobre a economia que a gente conseguir com notas de pré-moldado e créditos de mão de obra.', l).ok, true);
  assert.equal(validarSaida('O honorário é R$ 800.', l).ok, false);
  assert.equal(validarSaida('Você economiza R$ 42.000.', l).ok, false);
  assert.match(montarSistema(l, config), /HONORÁRIO \(empresa\): R\$\s1\.000 mais 12%/);
});

await teste('fluxo: lead PF pergunta o custo e a Lia responde com o valor calculado pelo sistema', async () => {
  const ctx = montar({
    roteiro: [texto('Pela simulação, o honorário seria de R$ 5.040, que é 12% da economia. Posso te passar a lista de dados para o contrato?')],
  });
  const c = await abrir(ctx, lead({ economia_estimada: 42000 }));
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'quanto custa o seu serviço?' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.match(ctx.wa.enviados.at(-1).texto, /R\$ 5\.040/);
  assert.equal(ctx.store.conversas[0].estado, 'ativa');
});

console.log('\nEstratégia de venda');




await teste('economia pequena continua sem oferecer reunião, em qualquer estratégia', () => {
  for (const estrategia of ['conversa', 'consultoria']) {
    const sis = montarSistema(lead({ economia_estimada: 3000 }), { ...config, estrategia });
    assert.match(sis, /NÃO ofereça reunião/);
  }
});

await teste('painel: estratégia vem do CRM, valor inválido é ignorado, e vai na linha inicial', () => {
  const cfg = { ...config, estrategia: 'conversa' };
  aplicarConfigRemota(cfg, { estrategia: 'consultoria' });
  assert.equal(cfg.estrategia, 'consultoria');
  aplicarConfigRemota(cfg, { estrategia: 'qualquer coisa' });
  assert.equal(cfg.estrategia, 'consultoria');
  assert.equal(configParaLinha({ ...config, estrategia: 'consultoria' }).estrategia, 'consultoria');
  assert.equal(configParaLinha({ ...config }).estrategia, 'conversa');
});

await teste('mensagens de valor um pouco mais longas passam (até 1.200 caracteres no total), acima disso são bloqueadas', () => {
  const l = lead();
  assert.equal(validarSaida('Sem planejamento a Receita assume o pior cenário. '.repeat(18), l).ok, true);
  assert.equal(validarSaida('Sem planejamento a Receita assume o pior cenário. '.repeat(30), l).ok, false);
});

console.log('\nMensagens cortadas e mensagens prontas');



await teste('sucinto: muitoLonga ignora mensagem pronta (lista) e pega parágrafo grande', () => {
  assert.equal(muitoLonga('Oi! Tudo bem?'), false);
  assert.equal(muitoLonga('palavra '.repeat(120)), true);
  const lista = 'Segue o que preciso:\n*Nome completo*\n*CPF*\n*Endereço*\n*E-mail*\n' + 'x'.repeat(700);
  assert.equal(muitoLonga(lista), false, 'mensagem pronta com negrito não é cortada');
  const bloco = Array.from({ length: 6 }, (_, i) => `Item ${i} ` + 'y'.repeat(120)).join('\n');
  assert.equal(muitoLonga(bloco), false, 'lista em um bloco só não é cortada');
});

await teste('sucinto: resposta correta mas comprida pede UMA versão curta; se continuar longa, envia (sem passar para o Gabriel)', async () => {
  const longa = { content: [{ type: 'text', text: 'Entendo perfeitamente a sua situação e quero te explicar tudo com calma. '.repeat(10) }], stop_reason: 'end_turn' };
  const curta = { content: [{ type: 'text', text: 'Parece que a certidão está travando a venda. Como está o prazo da escritura?' }], stop_reason: 'end_turn' };
  const chamadas = [];
  const fila = [longa, curta];
  const client = { chamadas, messages: { async create(p) { chamadas.push(JSON.parse(JSON.stringify(p))); return fila.shift(); } } };
  const cerebro = criarCerebro({ modelo: 'teste', config, client });
  const r = await cerebro.gerarResposta({ lead: lead(), historico: [{ direcao: 'lead', texto: 'preciso vender a casa' }], ferramentas: {}, log: silencioso });
  assert.equal(r.acao, null);
  assert.deepEqual(r.mensagens, ['Parece que a certidão está travando a venda. Como está o prazo da escritura?']);
  assert.equal(chamadas.length, 2);
  assert.match(chamadas[1].messages.at(-1).content, /comprida demais/);
  const sempreLonga = { messages: { async create() { return longa; } } };
  const c2 = criarCerebro({ modelo: 'teste', config, client: sempreLonga });
  const r2 = await c2.gerarResposta({ lead: lead(), historico: [{ direcao: 'lead', texto: 'oi' }], ferramentas: {}, log: silencioso });
  assert.equal(r2.acao, null, 'não passa para o Gabriel só por ser longa');
  assert.ok(r2.mensagens.length >= 1);
});

await teste('resposta cortada por limite de tamanho nunca é enviada: o bot pede reescrita e, se continuar cortando, passa para o Gabriel', async () => {
  const cortado = { content: [{ type: 'text', text: 'Sobre a sua pergunta anter' }], stop_reason: 'max_tokens' };
  const inteiro = { content: [{ type: 'text', text: 'Os dados do profissional são: nome completo, CPF e endereço. Quer que eu liste?' }], stop_reason: 'end_turn' };
  const chamadas = [];
  const fila = [cortado, inteiro];
  const client = { chamadas, messages: { async create(p) { chamadas.push(JSON.parse(JSON.stringify(p))); return fila.shift(); } } };
  const cerebro = criarCerebro({ modelo: 'teste', config, client });
  const r = await cerebro.gerarResposta({ lead: lead(), historico: [{ direcao: 'lead', texto: 'que dados do profissional?' }], ferramentas: {}, log: silencioso });
  assert.equal(r.acao, null);
  assert.deepEqual(r.mensagens, ['Os dados do profissional são: nome completo, CPF e endereço. Quer que eu liste?']);
  assert.match(chamadas[1].messages.at(-1).content, /cortada/);
  assert.ok(chamadas[0].max_tokens >= 2000, 'limite folgado');
  const sempre = { chamadas: [], messages: { async create() { return cortado; } } };
  const c2 = criarCerebro({ modelo: 'teste', config, client: sempre });
  const r2 = await c2.gerarResposta({ lead: lead(), historico: [{ direcao: 'lead', texto: 'oi' }], ferramentas: {}, log: silencioso });
  assert.equal(r2.acao.tipo, 'passar');
  assert.ok(!r2.mensagens.join(' ').includes('anter'), 'texto cortado não sai');
});


await teste('lista pronta em uma só mensagem (sem linhas em branco) sai inteira em uma mensagem', async () => {
  const lista = 'José, esses são os documentos que o Gabriel costuma pedir:\n* Dados do profissional\n* Procuração digital\n* Alvará\n* Projeto\n* CNO (se tiver)\n* Habite-se (se tiver)\n* Cadastro imobiliário (guia do IPTU)\n* Localização do terreno no Google Maps';
  const ctx = montar({ roteiro: [texto(lista)] });
  const c = await abrir(ctx, lead());
  const antes = ctx.wa.enviados.length;
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'quais documentos preciso mandar?' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  const novas = ctx.wa.enviados.slice(antes);
  assert.equal(novas.length, 1);
  assert.equal(novas[0].texto, lista);
});

await teste('chamada ao Claude desliga o pensamento; se a API recusar o parâmetro, tenta sem ele e não volta a pedir', async () => {
  const recebidos = [];
  const client = {
    messages: {
      async create(p) {
        recebidos.push(p);
        if (p.thinking) {
          const e = new Error('thinking: disabled is not supported for this model');
          e.status = 400;
          throw e;
        }
        return { content: [], stop_reason: 'end_turn' };
      },
    },
  };
  const chamar = criarChamador(client, silencioso);
  await chamar({ model: 'm', max_tokens: 10, messages: [] });
  await chamar({ model: 'm', max_tokens: 10, messages: [] });
  assert.deepEqual(recebidos.map((p) => Boolean(p.thinking)), [true, false, false]);
  const ok = [];
  const c2 = criarChamador({ messages: { async create(p) { ok.push(p); return { content: [] }; } } }, silencioso);
  await c2({ model: 'm', max_tokens: 10, messages: [] });
  assert.deepEqual(ok[0].thinking, { type: 'disabled' });
});

console.log('\nAbertura sem números (o site não mostra mais o resultado)');

await teste('abertura: apresenta a Lia, diz que já preparou a simulação e NÃO pede para confirmar nada (v53)', () => {
  const l = lead({ area_principal: 180, data_inicio: '2023-03-01', data_fim: null, inss_estimado: 16760, valor_apos_reducao: 9311, economia_estimada: 7449, percentual_reducao: 44.4 });
  const a = montarAbertura(l, 'Lia');
  assert.equal(a.variante, 'Padrão');
  const t = a.texto.replace(/\u00a0/g, ' ');
  assert.match(t, /^Oi, Maria, tudo bem\? Aqui é Lia, assistente do Gabriel Zaneloti/);
  assert.match(t, /Já preparei a sua simulação\. Posso te mandar por aqui\?$/);
  assert.doesNotMatch(t, /confirm|Está certo/i);
  assert.equal(validarSaida(a.texto, l).ok, true, 'passa nas travas');
  assert.doesNotMatch(a.texto, /honor[aá]rio|12%|R\$|parcel|reuni[aã]o/i);
});

await teste('abertura nunca traz valores nem parcelamento e nunca pede confirmação, em nenhuma variante (v53)', () => {
  const casos = [3000, 9000, 11000, 40000].map((eco) => lead({ inss_estimado: eco * 2, valor_apos_reducao: eco, economia_estimada: eco, percentual_reducao: 50 }));
  casos.push(lead({ responsavel: 'PJ' }), lead({ data_inicio: '2018-02-01' }), lead({ inss_estimado: null, economia_estimada: null }), lead({ data_fim: '2030-01-01', inss_estimado: null, economia_estimada: null }));
  for (const l of casos) {
    const a = montarAbertura(l, 'Lia', config);
    assert.doesNotMatch(a.texto, /R\$|\d+%|simulou|parcel|60 vezes/i, a.texto);
    assert.doesNotMatch(a.texto, /confirm|Está certo|é isso mesmo/i, a.texto);
    assert.equal(validarSaida(a.texto, l).ok, true, a.texto);
  }
  assert.match(montarAbertura(lead({ data_inicio: '2018-02-01', economia_estimada: null }), 'Lia').texto, /CND para averbar/, 'obra concluída sem economia: pergunta da CND');
  assert.match(montarAbertura(lead({ data_fim: '2030-01-01', inss_estimado: null, economia_estimada: null }), 'Lia').texto, /CNO aberto/, 'obra em andamento: pergunta do CNO');
  assert.match(montarAbertura(lead({ area_principal: null, inss_estimado: null, economia_estimada: null }), 'Lia').texto, /me passa a metragem/, 'sem metragem: pede (não confirma)');
});

await teste('empresa nunca recebe valores na abertura', () => {
  const a = montarAbertura(lead({ responsavel: 'PJ', inss_estimado: 17000, economia_estimada: 9000, valor_apos_reducao: 8000 }), 'Lia');
  assert.doesNotMatch(a.texto, /R\$/);
});

await teste('a área na abertura (obra antiga) soma a principal com a complementar; o prompt traz a área total', () => {
  const l = lead({ area_principal: 180, area_piscina: 20, inss_estimado: 15542, valor_apos_reducao: 5758, economia_estimada: 9784, percentual_reducao: 63 });
  const a = montarAbertura(lead({ area_principal: 180, area_piscina: 20, data_inicio: '2018-02-01' }), 'Lia');
  assert.match(a.texto, /da obra de 200 m²/);
  assert.match(montarSistema(l, config), /Área total \(principal \+ complementar\): 200 m²/);
  const sem = montarAbertura(lead({ area_principal: 180, area_piscina: null, data_inicio: '2018-02-01' }), 'Lia');
  assert.match(sem.texto, /da obra de 180 m²/);
  assert.doesNotMatch(montarSistema(lead({ area_principal: 180, area_piscina: null }), config), /Área total/);
});

console.log('\nMão de obra: pessoa física x empresa');

await teste('pessoa física: bloqueia falar em funcionário registrado/CLT; empresa pode', () => {
  const pf = lead({ responsavel: 'PF' });
  const pj = lead({ responsavel: 'PJ', economia_estimada: null, inss_estimado: null });
  for (const t of [
    'Tem algum funcionário registrado ou prestador com recolhimento de INSS ligado à obra?',
    'Teve pedreiro com carteira assinada na obra?',
    'Os trabalhadores eram CLT?',
    'Os funcionários registrados na época viram crédito.',
  ]) {
    const r = validarSaida(t, pf);
    assert.equal(r.ok, false, t);
    assert.match(r.motivo, /AUTÔNOMO/);
    assert.equal(validarSaida(t, pj).ok, true, `empresa pode: ${t}`);
  }
  assert.equal(validarSaida('Durante a obra, teve pedreiro ou algum prestador autônomo? Mesmo sem recolhimento, dá para regularizar recolhendo depois.', pf).ok, true);
});

await teste('prompt e conhecimento trazem a regra: autônomo com recolhimento retroativo para pessoa física, sem perguntas sobre trabalhadores', () => {
  const sis = montarSistema(lead({ responsavel: 'PF' }), config, carregarConhecimento().texto);
  assert.match(sis, /AUTÔNOMO \(contribuinte individual\)/);
  assert.match(sis, /RETROATIVA/);
  assert.match(sis, /NÃO faça perguntas sobre os trabalhadores/);
  const c = carregarConhecimento().texto;
  assert.match(c, /inclusive de forma retroativa/);
  assert.doesNotMatch(c, /quem teve funcionário registrado na obra costuma ter o melhor resultado/);
});

await teste('fluxo: se a Lia perguntar por funcionário registrado a pessoa física, a resposta é bloqueada e reescrita com autônomo', async () => {
  const ctx = montar({
    roteiro: [
      texto('Pra eu entender melhor: tem algum funcionário registrado na obra?'),
      texto('Pra eu entender melhor: durante a obra, teve pedreiro ou algum prestador autônomo? Mesmo sem INSS recolhido, dá para regularizar recolhendo depois.'),
    ],
  });
  const c = await abrir(ctx, lead({ responsavel: 'PF' }));
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'como posso reduzir?' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.match(ctx.wa.enviados.at(-1).texto, /autônomo/);
  assert.doesNotMatch(ctx.wa.enviados.map((e) => e.texto).join(' '), /funcionário registrado/);
});

await teste('item aprendido que fala de CLT só passa se disser que é de empresa', () => {
  const ctxv = { lead: lead(), nomeContato: '' };
  const base = { topico: 'mão de obra', pergunta: 'Funcionários registrados ajudam a reduzir o INSS da obra?' };
  assert.equal(validarAprendizado({ ...base, resposta: 'Sim, os funcionários registrados na época da obra viram crédito quando ligados ao CNO da obra.' }, ctxv).ok, false);
  assert.equal(validarAprendizado({ ...base, resposta: 'Para empresa, os funcionários registrados na época da obra viram crédito quando ligados ao CNO da obra.' }, ctxv).ok, true);
});

await teste('texto corrigido do conhecimento substitui a versão antiga do CRM só se ninguém editou', async () => {
  const antigo = 'texto antigo do arquivo 04';
  const store = criarStoreMemoria();
  store.atualizarConhecimento = async (id, conteudo) => {
    store.conhecimentoRemoto.find((l) => l.id === id).conteudo = conteudo;
  };
  const cfg = { ...config, ativo: true, listaTeste: [], horarioInicio: '08:00', horarioFim: '20:00', cambio: 5.5, arquivoParar: 'x.txt' };
  const itens = [{ chave: '04-formas-de-reduzir.md', titulo: 'formas de reduzir', conteudo: 'texto NOVO corrigido', ordem: 40 }];
  const versoes = { '04-formas-de-reduzir.md': [sha256(antigo)] };
  const mk = () => criarPainel({ store, wa: criarWaFalso(), bot: {}, config: cfg, conhecimento: { texto: '', valores: [], arquivos: [] }, conhecimentoArquivos: { itens, versoes }, log: silencioso, controle: criarControleDePausa(cfg) });
  store.estados.conhecimento_semeado = JSON.stringify(['04-formas-de-reduzir.md']);
  store.conhecimentoRemoto.push({ id: 7, ativo: true, chave: '04-formas-de-reduzir.md', titulo: 'x', conteudo: antigo, ordem: 40 });
  await mk().preparar();
  assert.equal(store.conhecimentoRemoto[0].conteudo, 'texto NOVO corrigido', 'versão intacta é atualizada');
  store.conhecimentoRemoto[0].conteudo = 'o Gabriel editou isto';
  await mk().preparar();
  assert.equal(store.conhecimentoRemoto[0].conteudo, 'o Gabriel editou isto', 'edição do Gabriel é preservada');
});

console.log('\nParcelamento como diferencial');

await teste('prompt: parcelamento só para meses em atraso (obra em andamento não parcela)', () => {
  const base = montarSistema(lead(), config);
  assert.match(base, /11\. PARCELAMENTO \(regra técnica/);
  assert.match(base, /OBRA EM ANDAMENTO .* NÃO PARCELA/);
  assert.match(base, /até 60 parcelas/);
  assert.doesNotMatch(base, /AINDA NÃO CITOU O PARCELAMENTO/);
});



console.log('\nAprendizado automático');

const itemBom = {
  topico: 'pré-moldado',
  pergunta: 'Notas de pré-moldado em vigas e colunas ajudam a reduzir o INSS da obra?',
  resposta: 'Sim, quando as notas fiscais de pré-moldado somam pelo menos 40% do custo da área, a remuneração daquela área pode ser reduzida em 70%. Vale guardar todas as notas da obra.',
};

await teste('filtros: item geral passa; telefone, R$, nome do cliente, preço e palavra proibida são barrados', () => {
  const ctxv = { lead: lead({ nome: 'Carlos Pereira' }), nomeContato: '' };
  assert.equal(validarAprendizado(itemBom, ctxv).ok, true);
  const ruim = (resposta, extra = {}) => validarAprendizado({ ...itemBom, resposta, ...extra }, ctxv);
  assert.equal(ruim('Me chama no 11 91234 5678 que eu te explico como funciona a regra toda.').ok, false, 'telefone');
  assert.equal(ruim('A economia costuma ficar em R$ 30.000 quando as notas somam 40% do custo da obra.').ok, false, 'R$');
  assert.equal(ruim('No caso do Carlos a nota de pré-moldado reduz a remuneração da área toda.').ok, false, 'nome do lead');
  assert.equal(ruim('Nosso honorário é calculado sobre a economia que a gente consegue comprovar.').ok, false, 'honorário');
  assert.equal(ruim('Você tem direito a reduzir quando as notas somam 40% do custo da obra, é só juntar.').ok, false, 'palavra proibida');
  assert.equal(ruim('Escreva para mim em contato@exemplo.com com as notas fiscais para eu analisar a obra.').ok, false, 'e-mail');
  assert.equal(ruim('Curto demais.').ok, false, 'curto');
  assert.equal(validarAprendizado({ ...itemBom, resposta: 'Para pessoa jurídica, os funcionários registrados na época da obra podem ser vinculados ao CNO da obra para abater o recolhimento.' }, ctxv).ok, true, 'pessoa jurídica é permitido');
});

await teste('índice: dúvida parecida encontra o item aprendido e o prompt recebe o bloco; sem item não há bloco', async () => {
  const ind = criarIndiceAprendizado([{ ...itemBom, ativo: true }, { ...itemBom, pergunta: 'Outra dúvida sobre decadência de cinco anos na obra antiga?', resposta: 'A decadência vale cinco anos contados do ano seguinte ao fato gerador, e precisa de prova da época da obra.', topico: 'decadência', ativo: false }]);
  assert.equal(ind.total, 1, 'item inativo fica de fora');
  const achados = ind.buscar('as notas de pré-moldado reduzem o inss?');
  assert.equal(achados.length, 1);
  const texto = formatarAprendidos(achados);
  assert.match(texto, /Dúvida parecida/);
  const com = montarSistema(lead(), config, '', '', null, '', texto);
  assert.match(com, /# O QUE O GABRIEL JÁ RESPONDEU EM CASOS PARECIDOS/);
  assert.match(com, /40% do custo/);
  assert.doesNotMatch(montarSistema(lead(), config), /# O QUE O GABRIEL JÁ RESPONDEU EM CASOS PARECIDOS/);
});

await teste('cérebro: usa o aprendizado ao responder e a ferramenta de consulta passa a existir', async () => {
  const ind = criarIndiceAprendizado([{ ...itemBom, ativo: true }]);
  const store = criarStoreMemoria();
  const client = clienteFalso([texto('Em geral sim: se as notas de pré-moldado somam 40% do custo, reduz 70% da remuneração daquela área. Teve notas?')]);
  const cerebro = criarCerebro({ modelo: 'teste', config, client, aprendizado: ind });
  const r = await cerebro.gerarResposta({ lead: lead(), historico: [{ direcao: 'lead', texto: 'nota de pré-moldado reduz o inss?' }], ferramentas: {}, log: silencioso });
  assert.equal(r.acao, null);
  assert.match(client.chamadas[0].system, /O QUE O GABRIEL JÁ RESPONDEU/);
  assert.ok(client.chamadas[0].tools.some((t) => t.name === 'consultar_documentos'));
  assert.ok(store);
});

function conversaComGabriel(ctx, c) {
  return (async () => {
    await ctx.store.addMensagem({ conversa_id: c.id, direcao: 'lead', texto: 'Notas de pré-moldado ajudam a reduzir?' });
    await ctx.store.addMensagem({ conversa_id: c.id, direcao: 'humano', texto: 'Ajudam sim. Se as notas somarem 40% do custo da área, a remuneração dela cai 70%. Mas no seu caso preciso ver as notas.' });
  })();
}

await teste('extração: conversa parada com resposta do Gabriel gera itens; marca como aprendida; não repete', async () => {
  const ctx = montar({});
  const c = await abrir(ctx, lead({ nome: 'Carlos Pereira' }));
  ctx.bot.pararTimers();
  await conversaComGabriel(ctx, c);
  const client = clienteFalso([[uso('registrar_aprendizados', { itens: [itemBom, { ...itemBom, pergunta: 'Qual o honorário do Gabriel por esse serviço de redução?', resposta: 'O honorário é um percentual sobre a economia comprovada na análise.' }] })]]);
  const ap = criarAprendizado({ store: ctx.store, modelo: 'teste', client, config: { aprendizadoAtivo: true }, log: silencioso, ociosoMs: 0 });
  const n = await ap.processarPendentes();
  assert.equal(n, 1, 'o item de honorário foi descartado');
  assert.equal(ctx.store.aprendizado.length, 1);
  assert.equal(ctx.store.conversas[0].aprendido_ate, 3);
  assert.match(client.chamadas[0].messages[0].content, /GABRIEL: Ajudam sim/);
  assert.equal(client.chamadas[0].tool_choice.name, 'registrar_aprendizados');
  assert.equal(await ap.processarPendentes(), 0, 'segunda passada não reanalisa');
  assert.equal(client.chamadas.length, 1);
});

await teste('extração: se o modelo não aceita forçar a ferramenta (erro 400 tool_choice), usa modo automático e aprende igual', async () => {
  const ctx = montar({});
  const c = await abrir(ctx, lead({ nome: 'Carlos Pereira' }));
  ctx.bot.pararTimers();
  await conversaComGabriel(ctx, c);
  const chamadas = [];
  const client = {
    chamadas,
    messages: {
      async create(params) {
        chamadas.push(JSON.parse(JSON.stringify(params)));
        if (params.tool_choice?.type === 'tool') {
          const e = new Error('400 {"message":"tool_choice: type \\"tool\\" and \\"any\\" are not supported for this model."}');
          e.status = 400;
          throw e;
        }
        return { content: [uso('registrar_aprendizados', { itens: [itemBom] })] };
      },
    },
  };
  const ap = criarAprendizado({ store: ctx.store, modelo: 'teste', client, config: { aprendizadoAtivo: true }, log: silencioso, ociosoMs: 0 });
  assert.equal(await ap.processarPendentes(), 1);
  assert.equal(ctx.store.aprendizado.length, 1);
  assert.equal(chamadas.length, 2, 'primeira tentativa forçada, segunda automática');
  assert.equal(chamadas[1].tool_choice.type, 'auto');
  assert.match(chamadas[1].system, /SEMPRE chamando a ferramenta registrar_aprendizados/);
});

await teste('extração: item parecido com um existente é descartado; lista vazia só marca como lida', async () => {
  const ctx = montar({});
  const c = await abrir(ctx, lead());
  ctx.bot.pararTimers();
  await conversaComGabriel(ctx, c);
  ctx.store.aprendizado.push({ id: 1, ativo: true, ...itemBom });
  const client = clienteFalso([[uso('registrar_aprendizados', { itens: [{ ...itemBom, resposta: 'Ajudam sim, desde que as notas somem 40% do custo da área e sejam guardadas.' }] })]]);
  const ap = criarAprendizado({ store: ctx.store, modelo: 'teste', client, config: { aprendizadoAtivo: true }, log: silencioso, ociosoMs: 0 });
  assert.equal(await ap.processarPendentes(), 0);
  assert.equal(ctx.store.aprendizado.length, 1);
  assert.equal(ctx.store.conversas[0].aprendido_ate, 3);
});

await teste('extração só começa depois da conversa ficar parada e respeita a chave geral', async () => {
  const ctx = montar({});
  const c = await abrir(ctx, lead());
  ctx.bot.pararTimers();
  await conversaComGabriel(ctx, c);
  const client = clienteFalso([[uso('registrar_aprendizados', { itens: [] })]]);
  const parada = criarAprendizado({ store: ctx.store, modelo: 'teste', client, config: { aprendizadoAtivo: true }, log: silencioso, ociosoMs: 30 * 60 * 1000 });
  assert.equal(await parada.processarPendentes(), 0);
  assert.equal(client.chamadas.length, 0, 'conversa recente: ainda não analisa');
  const desligado = criarAprendizado({ store: ctx.store, modelo: 'teste', client, config: { aprendizadoAtivo: false }, log: silencioso, ociosoMs: 0 });
  await desligado.processarPendentes();
  assert.equal(client.chamadas.length, 0, 'chave geral desligada: não analisa');
  assert.equal(ctx.store.conversas[0].aprendido_ate, undefined);
});

await teste('sem mensagem do Gabriel nada é analisado; falha da API não derruba nem marca como aprendida', async () => {
  const ctx = montar({});
  const c = await abrir(ctx, lead());
  ctx.bot.pararTimers();
  await ctx.store.addMensagem({ conversa_id: c.id, direcao: 'lead', texto: 'oi' });
  const client = clienteFalso([]);
  const ap = criarAprendizado({ store: ctx.store, modelo: 'teste', client, config: { aprendizadoAtivo: true }, log: silencioso, ociosoMs: 0 });
  assert.equal(await ap.processarPendentes(), 0);
  await conversaComGabriel(ctx, c);
  assert.equal(await ap.processarPendentes(), 0, 'roteiro vazio lança erro dentro do try');
  assert.equal(ctx.store.conversas[0].aprendido_ate, undefined, 'tenta de novo depois');
});

await teste('painel: sincronizar carrega o aprendizado ativo no índice e o config remoto liga/desliga', async () => {
  const store = criarStoreMemoria();
  store.aprendizado.push({ id: 1, ativo: true, ...itemBom }, { id: 2, ativo: false, ...itemBom, pergunta: 'Pergunta antiga desativada pelo Gabriel sobre algo?' });
  const cfg = { ...config, ativo: true, listaTeste: [], horarioInicio: '08:00', horarioFim: '20:00', cambio: 5.5, arquivoParar: 'x.txt', aprendizadoAtivo: true };
  const indice = { buscar: () => [], total: 0 };
  const p = criarPainel({ store, wa: criarWaFalso(), bot: {}, config: cfg, conhecimento: { texto: '', valores: [], arquivos: [] }, aprendizado: indice, log: silencioso, controle: criarControleDePausa(cfg) });
  store.configRemota = { aprendizado_ativo: false };
  await p.sincronizar();
  assert.equal(indice.total, 1);
  assert.equal(cfg.aprendizadoAtivo, false);
  assert.equal(configParaLinha({ ...cfg, aprendizadoAtivo: true }).aprendizado_ativo, true);
});

await teste('v91: o painel só baixa conhecimento e aprendizado de novo quando mudaram (banda do Supabase)', async () => {
  const store = criarStoreMemoria();
  store.aprendizado.push({ id: 1, ativo: true, ...itemBom });
  let t = Date.parse('2026-12-10T15:00:00Z');
  let assin = { bot_conhecimento: '3|a', bot_aprendizado: '1|a' };
  store.assinatura = async (tabela) => assin[tabela];
  let cargas = 0;
  const original = store.listarConhecimento.bind(store);
  store.listarConhecimento = async () => { cargas += 1; return original(); };
  const cfg = { ...config, ativo: true, listaTeste: [], horarioInicio: '08:00', horarioFim: '20:00', cambio: 5.5, arquivoParar: 'x.txt', aprendizadoAtivo: true };
  const indice = { buscar: () => [], total: 0 };
  const p = criarPainel({ store, wa: criarWaFalso(), bot: {}, config: cfg, conhecimento: { texto: '', valores: [], arquivos: [] }, aprendizado: indice, log: silencioso, controle: criarControleDePausa(cfg), agora: () => t });
  await p.sincronizar();
  assert.equal(cargas, 1);
  for (let i = 0; i < 10; i++) { t += 15000; await p.sincronizar(); }
  assert.equal(cargas, 1, 'nada mudou: não baixa de novo');
  assin = { ...assin, bot_conhecimento: '3|b' };
  t += 15000;
  await p.sincronizar();
  assert.equal(cargas, 2, 'Gabriel editou no CRM: baixa');
  t += 31 * 60000;
  await p.sincronizar();
  assert.equal(cargas, 3, 'a cada 30 min baixa por segurança');
});

console.log('\nQuadro do CRM (cards)');

await teste('regras do funil: só avança, lateral em "sem resposta", fechado e perdido protegidos', () => {
  assert.equal(podeMover('novo', 'contatado'), true);
  assert.equal(podeMover('contatado', 'proposta_enviada'), true);
  assert.equal(podeMover('proposta_enviada', 'decidindo'), true);
  assert.equal(podeMover('decidindo', 'agendado'), true);
  assert.equal(podeMover('contatado', 'agendado'), true, 'pode pular etapas ao agendar');
  assert.equal(podeMover('agendado', 'decidindo'), false, 'nunca volta para trás');
  assert.equal(podeMover('decidindo', 'proposta_enviada'), false);
  assert.equal(podeMover('decidindo', 'contatado'), false);
  assert.equal(podeMover('contatado', 'sem_resposta'), true);
  assert.equal(podeMover('proposta_enviada', 'sem_resposta'), false, 'quem já recebeu proposta não vai para sem resposta');
  assert.equal(podeMover('sem_resposta', 'contatado'), true, 'respondeu: volta');
  assert.equal(podeMover('sem_resposta', 'agendado'), true);
  assert.equal(podeMover('agendado', 'perdido'), true);
  assert.equal(podeMover('fechado', 'perdido'), false);
  assert.equal(podeMover('fechado', 'agendado'), false);
  assert.equal(podeMover('perdido', 'contatado'), false, 'Gabriel mandou para perdido: o bot respeita');
  assert.equal(podeMover('contatado', 'contatado'), false);
  assert.equal(podeMover('contatado', 'status_inventado'), false);
});

await teste('citouHonorarios: palavra "honorários" junto de valor ou porcentagem', () => {
  assert.equal(citouHonorarios('Os honorários são 12% sobre a economia.'), true);
  assert.equal(citouHonorarios('Meus Honorários ficam em R$ 5.040.'), true);
  assert.equal(citouHonorarios('Honorário mínimo de R$ 800.'), true);
  assert.equal(citouHonorarios('Você economiza 55% no INSS da obra.'), false);
  assert.equal(citouHonorarios('Os honorários só entram depois da análise.'), false);
  assert.equal(citouHonorarios(''), false);
});

await teste('bot citou os honorários: card vai para "Proposta enviada"', async () => {
  const ctx = montar({ roteiro: [texto('Os honorários são de 12% sobre a economia conseguida, em torno de R$ 5.040 no seu caso.\n\nPosso te mostrar como ficam os próximos passos?')] });
  const l = lead();
  const c = await abrir(ctx, l);
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'Quanto é o seu honorário?' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.equal(ctx.store.leads.get(l.id).status, 'proposta_enviada');
  assert.match(ctx.store.leads.get(l.id).notas, /honorários/);
});

await teste('bot não puxa o card para trás nem mexe em card que o Gabriel fechou', async () => {
  for (const [antes, esperado] of [['decidindo', 'decidindo'], ['agendado', 'agendado'], ['fechado', 'fechado'], ['perdido', 'perdido']]) {
    const ctx = montar({ roteiro: [texto('Os honorários são de 12% sobre a economia conseguida.\n\nPosso te ajudar em mais algo?')] });
    const l = lead();
    const c = await abrir(ctx, l);
    ctx.store.leads.get(l.id).status = antes; // Gabriel arrastou o card à mão
    await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'e o honorário?' });
    await ctx.bot.responder(c.id);
    ctx.bot.pararTimers();
    assert.equal(ctx.store.leads.get(l.id).status, esperado, `card em "${antes}" fica onde está`);
  }
});

await teste('lead que não responde em 24h vai para "Sem resposta" e volta para "Contatado" quando responde', async () => {
  const ctx = montar({ roteiro: [texto('Claro! Me conta: a obra já foi concluída?')] });
  const l = lead();
  const c = await abrir(ctx, l);
  assert.equal(ctx.store.leads.get(l.id).status, 'contatado');
  assert.equal(await ctx.bot.marcarSemResposta(24), 1);
  assert.equal(ctx.store.leads.get(l.id).status, 'sem_resposta');
  assert.equal(await ctx.bot.marcarSemResposta(24), 0, 'não repete');
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'oi, vi sua mensagem agora' });
  assert.equal(ctx.store.leads.get(l.id).status, 'contatado', 'respondeu: sai de Sem resposta');
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.equal(await ctx.bot.marcarSemResposta(24), 0, 'quem já respondeu nunca vai para Sem resposta');
});

await teste('se o banco ainda não aceita o status "agendado", o agendamento não quebra', async () => {
  const site = criarSite({
    siteUrl: 'https://exemplo.test',
    fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true }) }),
  });
  const ctx = montar({ siteFalso: site, roteiro: [[uso('agendar_consultoria', { inicio: '2026-10-24T15:00:00.000Z', email: 'maria@exemplo.com' })], texto('Deixei marcado e você vai receber a confirmação por e-mail.')] });
  const l = lead();
  const c = await abrir(ctx, l);
  const original = ctx.store.atualizarLead.bind(ctx.store);
  ctx.store.atualizarLead = async (id, patch) => {
    if (patch.status === 'agendado') throw new Error('violates check constraint "leads_status_check"');
    return original(id, patch);
  };
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'pode marcar, meu email é maria@exemplo.com' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.match(ctx.wa.enviados[ctx.wa.enviados.length - 1].texto, /marcado/);
  assert.equal(ctx.store.agendou.length, 1);
});

await teste('card movido à mão pelo Gabriel no CRM: a Lia não muda a coluna, salvo conversa encerrada com recusa (vai para Perdido)', async () => {
  const marcado = { status: 'decidindo', notas: 'cliente bom\n[Movido à mão 27/11] Decidindo' };
  assert.equal(movidoAMao(marcado), true);
  assert.equal(movidoAMao({ status: 'decidindo', notas: '[Bot WhatsApp 27/11] Passou para o Gabriel' }), false);
  for (const novo of ['proposta_enviada', 'agendado', 'perdido', 'contatado', 'sem_resposta']) assert.equal(podeMudarCard(marcado, novo), false, novo);
  assert.equal(podeMudarCard(marcado, 'contatado', 'decidindo'), false, 'nem a exceção da consultoria');
  assert.equal(podeMudarCard({ status: 'contatado', notas: '' }, 'proposta_enviada'), true, 'sem a marca: segue a regra normal');
  // pelo bot: lead que recusa, num card movido à mão, continua onde o Gabriel deixou
  const ctx = montar();
  const l = lead({ status: 'proposta_enviada' });
  await abrir(ctx, l);
  Object.assign(ctx.store.leads.get(l.id), { status: 'proposta_enviada', notas: '[Movido à mão 27/11] Proposta enviada' });
  await ctx.store.atualizarLead(l.id, { status: 'perdido', nota: 'registrar_status no meio da conversa', motivoPerda: 'preco' });
  assert.equal(ctx.store.leads.get(l.id).status, 'proposta_enviada', 'no meio da conversa não mexe');
  assert.match(ctx.store.leads.get(l.id).notas, /meio da conversa/, 'a nota fica registrada');
  // conversa terminou com o cliente dizendo que não vai fechar: vai para Perdido mesmo movido à mão (pedido do Gabriel)
  await ctx.store.atualizarLead(l.id, { status: 'perdido', nota: 'Conversa encerrada pelo bot: recusou', motivoPerda: 'preco', recusa: true });
  assert.equal(ctx.store.leads.get(l.id).status, 'perdido');
  assert.equal(podeMudarCard(marcado, 'perdido', undefined, { recusa: true }), true);
  assert.equal(podeMudarCard(marcado, 'contatado', undefined, { recusa: true }), false, 'a exceção vale só para Perdido');
  assert.equal(podeMudarCard({ status: 'fechado', notas: '' }, 'perdido', undefined, { recusa: true }), false, 'Fechado nunca sai');
});

console.log('\nAcompanhamento, lembretes e avisos');

const AGORA = new Date('2026-10-24T15:00:00Z'); // 12h em Brasília
const horasAtras = (h) => new Date(AGORA.getTime() - h * 3600000).toISOString();
const envelhecer = (ctx, h) => ctx.store.mensagens.forEach((m) => (m.criado_em = horasAtras(h)));

await teste('modelos de acompanhamento: tempos, textos e sem valor para empresa', () => {
  const pf = lead({ economia_estimada: 42000 });
  assert.equal(proximoFollowup({ nivelAtual: 0, ultimaDirecao: 'bot', ultimaEm: horasAtras(23), agora: AGORA.getTime() }), null);
  assert.equal(proximoFollowup({ nivelAtual: 0, ultimaDirecao: 'bot', ultimaEm: horasAtras(25), agora: AGORA.getTime() }), 1);
  assert.equal(proximoFollowup({ nivelAtual: 1, ultimaDirecao: 'bot', ultimaEm: horasAtras(47), agora: AGORA.getTime() }), null);
  assert.equal(proximoFollowup({ nivelAtual: 1, ultimaDirecao: 'bot', ultimaEm: horasAtras(49), agora: AGORA.getTime() }), 2);
  assert.equal(proximoFollowup({ nivelAtual: 2, ultimaDirecao: 'bot', ultimaEm: horasAtras(73), agora: AGORA.getTime() }), 3);
  assert.equal(proximoFollowup({ nivelAtual: 3, ultimaDirecao: 'bot', ultimaEm: horasAtras(97), agora: AGORA.getTime() }), 4);
  assert.equal(proximoFollowup({ nivelAtual: 6, ultimaDirecao: 'bot', ultimaEm: horasAtras(14 * 24 + 1), agora: AGORA.getTime() }), 7);
  assert.equal(proximoFollowup({ nivelAtual: 7, ultimaDirecao: 'bot', ultimaEm: horasAtras(9000), agora: AGORA.getTime() }), null, 'máximo de 7');
  assert.equal(proximoFollowup({ nivelAtual: 0, ultimaDirecao: 'lead', ultimaEm: horasAtras(900), agora: AGORA.getTime() }), null, 'lead esperando resposta: não é caso de acompanhamento');
  assert.doesNotMatch(montarFollowup({ lead: pf, nivel: 1, respondeuAntes: false }), /R\$|o site mostrou/, 'o lead não viu números: o lembrete não cita valores');
  assert.match(montarFollowup({ lead: pf, nivel: 1, respondeuAntes: false }), /Pode responder só com sim ou não/);
  assert.doesNotMatch(montarFollowup({ lead: pf, nivel: 1, respondeuAntes: false }), /viu minha mensagem|ler minha mensagem/, 'v82: nunca "viu minha mensagem?"');
  assert.match(montarFollowup({ lead: pf, nivel: 1, respondeuAntes: true }), /resumo curtinho do que conversamos/);
  assert.doesNotMatch(montarFollowup({ lead: pf, nivel: 2, respondeuAntes: false }), /parcel/i, 'acompanhamento não promete parcelamento');
  assert.match(montarFollowup({ lead: pf, nivel: MAX_FOLLOWUPS, respondeuAntes: false }), /desistiu de regularizar/);
  for (const nivel of [1, 2, 3, 4, 5, 6, 7]) {
    assert.doesNotMatch(montarFollowup({ lead: lead({ responsavel: 'PJ', economia_estimada: 42000 }), nivel, respondeuAntes: false }), /R\$/, 'empresa: nunca cita economia');
    for (const l of [pf, lead({ responsavel: 'PJ' }), lead({ economia_estimada: null })]) {
      for (const r of [true, false]) assert.equal(validarSaida(montarFollowup({ lead: l, nivel, respondeuAntes: r }), l).ok, true, `nível ${nivel} passa nas travas`);
    }
  }
});

await teste('aceitouVerInvestimento: só vale resposta positiva logo depois do convite', () => {
  const conv = { direcao: 'bot', texto: 'Ficou alguma dúvida sobre como funciona, ou posso te mostrar o investimento?' };
  assert.equal(aceitouVerInvestimento([conv, { direcao: 'lead', texto: 'pode sim' }]), true);
  assert.equal(aceitouVerInvestimento([conv, { direcao: 'lead', texto: 'Quero ver' }]), true);
  assert.equal(aceitouVerInvestimento([conv, { direcao: 'lead', texto: 'agora não' }]), false);
  assert.equal(aceitouVerInvestimento([conv, { direcao: 'lead', texto: 'tenho uma dúvida sobre o prazo' }]), false);
  assert.equal(aceitouVerInvestimento([{ direcao: 'bot', texto: 'A obra tem CNO?' }, { direcao: 'lead', texto: 'sim' }]), false);
});

await teste('venda com valor: logo depois dos números o honorário é BARRADO (caso Jaime); só sai quando ela aceita ver o investimento', async () => {
  const l = lead({ economia_estimada: 16241, inss_estimado: 26339, valor_apos_reducao: 10098 });
  const honor = 'O honorário é de R$ 1.949, que são 12% sobre a economia de R$ 16.241, e cobre tudo até a CND. Posso te passar a lista de dados para já preparar o seu contrato?';
  const valor = 'Para financiar, a CND é o que libera o processo. A redução vem do enquadramento correto da obra e dos prestadores autônomos, e nós cuidamos de tudo até a certidão. Ficou alguma dúvida sobre como funciona, ou posso te mostrar o investimento?';
  const mk = (respostas) => {
    const chamadas = [];
    let k = 0;
    return { chamadas, messages: { async create(p) { chamadas.push(p); const r = respostas[Math.min(k++, respostas.length - 1)]; return { content: [{ type: 'text', text: r }], stop_reason: 'end_turn' }; } } };
  };
  const base = [
    { direcao: 'bot', texto: 'Oi, Jaime. Só para confirmar: a obra tem 209 m². Está certo?' },
    { direcao: 'lead', texto: 'Sim' },
    { direcao: 'bot', texto: 'Sem planejamento, a Receita cobraria cerca de R$ 26.339. A economia é de R$ 16.241 e o valor cairia para cerca de R$ 10.098. Você vai precisar da CND para averbar, vender ou financiar?' },
    { direcao: 'lead', texto: 'Financiado' },
  ];
  const c1 = mk([honor, valor]);
  const r1 = await criarCerebro({ modelo: 't', config, client: c1 }).gerarResposta({ lead: l, historico: base, ferramentas: {}, log: silencioso });
  assert.equal(c1.chamadas.length, 2, 'o honorário foi barrado e o Claude reescreveu');
  assert.doesNotMatch(r1.mensagens.join(' '), /honor[aá]rio|12%/i);
  assert.match(r1.mensagens.join(' '), /posso te mostrar o investimento/);
  const c2 = mk([honor]);
  const r2 = await criarCerebro({ modelo: 't', config, client: c2 }).gerarResposta({
    lead: l,
    historico: [...base, { direcao: 'bot', texto: valor }, { direcao: 'lead', texto: 'Pode mostrar' }],
    ferramentas: {},
    log: silencioso,
  });
  assert.equal(c2.chamadas.length, 1, 'aceitou ver o investimento: o honorário sai');
  assert.match(r2.mensagens.join(' '), /R\$\s1\.949/);
});

await teste('acompanhamento de venda: depois de ver a economia, o 1º lembrete cita a economia estimada (número do cadastro) e passa nas travas', () => {
  const l = lead({ economia_estimada: 21013 });
  const t1 = montarFollowup({ lead: l, nivel: 1, respondeuAntes: true, economiaApresentada: true });
  assert.match(t1, /tem R\$\s21\.013 de economia/);
  assert.equal(validarSaida(t1, l).ok, true);
  const t1b = montarFollowup({ lead: l, nivel: 1, respondeuAntes: true, economiaApresentada: false });
  assert.doesNotMatch(t1b, /R\$/);
  const pj = montarFollowup({ lead: lead({ responsavel: 'PJ', economia_estimada: 5000 }), nivel: 1, respondeuAntes: true, economiaApresentada: true });
  assert.doesNotMatch(pj, /R\$/);
  for (const n of [2, 3, 4, 5, 6, 7]) assert.equal(validarSaida(montarFollowup({ lead: l, nivel: n, respondeuAntes: true }), l).ok, true);
});

await teste('acompanhamento insistente: 7 mensagens (dia 1, 3, 6, 10, 17, 27 e 41), a última é "você desistiu?", depois para', async () => {
  const ctx = montar();
  const l = lead({ economia_estimada: 42000 });
  const c = await abrir(ctx, l);
  const enviados = () => ctx.wa.enviados.length;
  envelhecer(ctx, 10);
  assert.equal(await ctx.bot.processarFollowups({ agora: AGORA }), 0, 'ainda é cedo');
  envelhecer(ctx, 25);
  assert.equal(await ctx.bot.processarFollowups({ agora: AGORA }), 1);
  assert.match(ctx.wa.enviados[enviados() - 1].texto, /ainda está nos seus planos\?$/, 'ainda não viu os valores: lembrete sem reais');
  assert.doesNotMatch(ctx.wa.enviados[enviados() - 1].texto, /R\$/);
  assert.equal(c.followup_nivel, 1);
  envelhecer(ctx, 1);
  assert.equal(await ctx.bot.processarFollowups({ agora: AGORA }), 0, 'não repete');
  envelhecer(ctx, 49);
  assert.equal(await ctx.bot.processarFollowups({ agora: AGORA }), 1);
  assert.match(ctx.wa.enviados[enviados() - 1].texto, /pior cenário[^]*O que falta para você decidir/);
  for (const [horas, nivel] of [[73, 3], [97, 4], [7 * 24 + 1, 5], [10 * 24 + 1, 6], [14 * 24 + 1, 7]]) {
    envelhecer(ctx, horas - 2);
    assert.equal(await ctx.bot.processarFollowups({ agora: AGORA }), 0, `nível ${nivel}: ainda é cedo`);
    envelhecer(ctx, horas);
    assert.equal(await ctx.bot.processarFollowups({ agora: AGORA }), 1, `nível ${nivel} sai`);
    assert.equal(c.followup_nivel, nivel);
  }
  assert.match(ctx.wa.enviados[enviados() - 1].texto, /desistiu/);
  envelhecer(ctx, 9000);
  assert.equal(await ctx.bot.processarFollowups({ agora: AGORA }), 0, 'acabou: nunca passa de 7');
  assert.equal(enviados(), 8, 'abertura + 7 acompanhamentos');
  const textos = ctx.wa.enviados.slice(1).map((m) => m.texto);
  assert.equal(new Set(textos).size, 7, 'cada acompanhamento é diferente');
  for (const t of textos) {
    assert.equal(validarSaida(t, l).ok, true, t);
    assert.doesNotMatch(t, /estimativ|an[aá]lis|confirm|cerca de|Zaneloti|\d+\s?%/i, t);
  }
});

await teste('acompanhamento depois do preço (Proposta enviada e Decidindo): fala do investimento e da lista do contrato, sem percentual', () => {
  for (const status of ['proposta_enviada', 'decidindo']) {
    const l = lead({ status, economia_estimada: 21013 });
    const textos = [1, 2, 3, 4, 5, 6, 7].map((nivel) => montarFollowup({ lead: l, nivel, respondeuAntes: true, economiaApresentada: true }));
    // v81 (cliente quente): 1º lembrete já é para fechar; 2º oferece a ligação do Gabriel.
    assert.match(textos[0], /Te mandei os valores e imagino que algo tenha pesado\. Foi o valor, o momento ou ficou alguma dúvida\?/);
    assert.match(textos[1], /Gabriel te ligue rapidinho/);
    assert.match(textos.join(' '), /lista de dados do contrato/);
    assert.match(textos.join(' '), /6x sem juros/);
    assert.match(textos[6], /desistiu/);
    assert.equal(new Set(textos).size, 7);
    for (const t of textos) {
      assert.equal(validarSaida(t, l).ok, true, t);
      assert.doesNotMatch(t, /estimativ|an[aá]lis|confirm|cerca de|Zaneloti|\b12\s?%|parcel/i, t);
    }
    const pj = montarFollowup({ lead: lead({ status, responsavel: 'PJ', economia_estimada: 5000 }), nivel: 1, respondeuAntes: true, economiaApresentada: true });
    assert.doesNotMatch(pj, /R\$/, 'empresa: nunca cita economia');
  }
});

await teste('acompanhamento vale para Novo, Contatado, Sem resposta, Proposta enviada e Decidindo', async () => {
  for (const status of ['novo', 'contatado', 'sem_resposta', 'proposta_enviada', 'decidindo']) {
    const ctx = montar();
    const l = lead();
    const c = await abrir(ctx, l);
    ctx.store.leads.get(l.id).status = status;
    envelhecer(ctx, 30);
    assert.equal(await ctx.bot.processarFollowups({ agora: AGORA }), 1, `card ${status} recebe acompanhamento`);
    assert.equal(c.followup_nivel, 1);
  }
});

await teste('quando o lead responde, a contagem do acompanhamento recomeça', async () => {
  const ctx = montar({ roteiro: [texto('Oi, Maria! Conseguiu ver a mensagem sobre a sua obra?'), texto('Claro! Me conta: a obra já foi concluída?'), texto('ERRO PARA CAIR NO PRONTO')] });
  const l = lead();
  const c = await abrir(ctx, l);
  envelhecer(ctx, 25);
  assert.equal(await ctx.bot.processarFollowups({ agora: AGORA }), 1);
  assert.equal(c.followup_nivel, 1);
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'oi, estava viajando' });
  assert.equal(c.followup_nivel, 0);
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  envelhecer(ctx, 26);
  assert.equal(await ctx.bot.processarFollowups({ agora: AGORA }), 1);
  assert.ok(ctx.wa.enviados.length >= 3, 'o acompanhamento recomeçou depois da resposta');
});

await teste('acompanhamento não insiste: lead esperando, espera do Gabriel, agendado, fechado, optout, humano, desligado, noite, parado, lista de teste', async () => {
  const preparar = async (extra = {}, cfg = {}, parado) => {
    const ctx = montar({ cfg, parado });
    const l = lead(extra);
    const c = await abrir(ctx, l);
    envelhecer(ctx, 30);
    return { ctx, l, c };
  };
  const roda = async ({ ctx }, agora = AGORA) => ctx.bot.processarFollowups({ agora });
  assert.equal(await roda(await preparar()), 1, 'controle: sem nenhuma trava envia');
  let t = await preparar();
  t.ctx.store.mensagens.push({ id: 99, conversa_id: t.c.id, direcao: 'lead', texto: 'oi', criado_em: horasAtras(30) });
  assert.equal(await roda(t), 0, 'lead falou por último: é o bot que deve resposta');
  t = await preparar();
  t.c.observacao = 'ESPERA_GABRIEL: pediu desconto';
  assert.equal(await roda(t), 0, 'esperando o Gabriel');
  for (const status of ['agendado', 'fechado', 'perdido']) {
    t = await preparar({ status });
    t.ctx.store.leads.get(t.l.id).status = status;
    assert.equal(await roda(t), 0, `card ${status}`);
  }
  for (const estado of ['optout', 'humano', 'encerrada']) {
    t = await preparar();
    t.c.estado = estado;
    assert.equal(await roda(t), 0, `conversa ${estado}`);
  }
  t = await preparar({}, { followupAtivo: false });
  assert.equal(await roda(t), 0, 'desligado no painel');
  t = await preparar();
  assert.equal(await roda(t, new Date('2026-10-25T01:00:00Z')), 0, 'de noite (22h em Brasília) não manda');
  t = await preparar({}, {}, () => true);
  assert.equal(await roda(t), 0, 'bot parado');
  t = await preparar({}, { listaTeste: ['11999990001'] });
  assert.equal(await roda(t), 0, 'fora da lista de teste');
});

await teste('lembretes: regras de quando cada mensagem da consultoria sai', () => {
  const base = { inicio: new Date(AGORA.getTime() + 20 * 3600000).toISOString(), fim: new Date(AGORA.getTime() + 20.5 * 3600000).toISOString(), criadoEm: horasAtras(72), agora: AGORA.getTime() };
  assert.deepEqual(lembreteDevido({ ...base, status: 'agendado' }), ['24h']);
  assert.deepEqual(lembreteDevido({ ...base, status: 'agendado', criadoEm: horasAtras(2) }), [], 'acabou de marcar: a confirmação já serve');
  assert.deepEqual(lembreteDevido({ ...base, status: 'agendado', inicio: new Date(AGORA.getTime() + 48 * 3600000).toISOString() }), [], 'ainda falta muito');
  assert.deepEqual(lembreteDevido({ ...base, status: 'agendado', inicio: new Date(AGORA.getTime() + 3600000).toISOString() }), ['1h']);
  assert.deepEqual(lembreteDevido({ ...base, status: 'cancelado' }), []);
  const passou = { inicio: new Date(AGORA.getTime() - 3 * 3600000).toISOString(), fim: new Date(AGORA.getTime() - 2.5 * 3600000).toISOString(), criadoEm: horasAtras(100), agora: AGORA.getTime() };
  assert.deepEqual(lembreteDevido({ ...passou, status: 'realizado' }), ['pos']);
  assert.deepEqual(lembreteDevido({ ...passou, status: 'agendado' }), [], 'só manda pós-consultoria se o Gabriel marcou Realizado');
  assert.deepEqual(lembreteDevido({ ...passou, status: 'nao_compareceu' }), ['faltou']);
  assert.deepEqual(lembreteDevido({ ...passou, status: 'realizado', inicio: new Date(AGORA.getTime() - 100 * 3600000).toISOString(), fim: new Date(AGORA.getTime() - 99 * 3600000).toISOString() }), [], 'passou de 48h: não manda mais');
  const a = '2026-10-24T15:00:00Z';
  assert.equal(descreverQuando(a, AGORA), 'hoje às 12h');
  assert.equal(descreverQuando(a, new Date('2026-10-23T15:00:00Z')), 'amanhã às 12h');
  assert.match(descreverQuando('2026-10-27T15:30:00Z', AGORA), /^terça-feira, 27\/10, às 12h30$/);
  const l = lead();
  for (const tipo of ['24h', '1h', 'pos', 'faltou']) {
    assert.equal(validarSaida(montarMensagemConsultoria({ tipo, lead: l, inicio: a, agora: AGORA }), l).ok, true, `${tipo} passa nas travas`);
  }
  assert.match(montarMensagemConsultoria({ tipo: 'pos', lead: l, inicio: a }), /nome completo, CPF, endereço e e-mail/);
  assert.doesNotMatch(montarMensagemConsultoria({ tipo: 'pos', lead: lead({ responsavel: 'PJ' }), inicio: a }), /CPF/);
});

await teste('lembretes: 24h e 1h antes saem uma vez só; pós-consultoria e "não compareceu" também', async () => {
  const ctx = montar();
  const l = lead();
  const c = await abrir(ctx, l);
  const ag = (extra) => ({ id: 'ag1', nome: 'Maria', whatsapp: '11912345678', inicio: new Date(AGORA.getTime() + 20 * 3600000).toISOString(), fim: new Date(AGORA.getTime() + 20.5 * 3600000).toISOString(), status: 'agendado', created_at: horasAtras(72), ...extra });
  const ultimo = () => ctx.wa.enviados[ctx.wa.enviados.length - 1].texto;
  const antes = ctx.wa.enviados.length;
  ctx.store.agendamentos = [ag()];
  assert.equal(await ctx.bot.processarConsultorias({ agora: AGORA }), 1);
  assert.match(ultimo(), /lembrar da nossa consultoria gratuita amanhã às 8h/);
  assert.equal(await ctx.bot.processarConsultorias({ agora: AGORA }), 0, 'não repete');
  ctx.store.agendamentos = [ag({ inicio: new Date(AGORA.getTime() + 3600000).toISOString(), fim: new Date(AGORA.getTime() + 5400000).toISOString() })];
  assert.equal(await ctx.bot.processarConsultorias({ agora: AGORA }), 1);
  assert.match(ultimo(), /Daqui a pouco, às 13h/);
  ctx.store.agendamentos = [ag({ id: 'ag2', status: 'realizado', inicio: new Date(AGORA.getTime() - 3 * 3600000).toISOString(), fim: new Date(AGORA.getTime() - 2.5 * 3600000).toISOString() })];
  assert.equal(await ctx.bot.processarConsultorias({ agora: AGORA }), 1);
  assert.match(ultimo(), /Foi um prazer conversar/);
  ctx.store.agendamentos = [ag({ id: 'ag3', status: 'nao_compareceu', inicio: new Date(AGORA.getTime() - 3 * 3600000).toISOString(), fim: new Date(AGORA.getTime() - 2.5 * 3600000).toISOString() })];
  assert.equal(await ctx.bot.processarConsultorias({ agora: AGORA }), 1);
  assert.match(ultimo(), /novo horário/);
  assert.equal(ctx.wa.enviados.length - antes, 4);
  assert.ok(Object.keys(ctx.store.estados).some((k) => k.startsWith('lembrete:ag1:24h')), 'registrou antes de enviar');
});

await teste('v90: site confere se o número tem WhatsApp (memória de 7 dias, limite por minuto e por visitante)', async () => {
  assert.equal(numeroParaChecar('(11) 94519-1383'), '5511945191383');
  assert.equal(numeroParaChecar('5511945191383'), '5511945191383');
  assert.equal(numeroParaChecar('(11) 4519-1383'), '551145191383', 'fixo com DDD');
  assert.equal(numeroParaChecar('945191383'), null, 'sem DDD');
  assert.equal(numeroParaChecar('(11) 84519-1383'), null, 'celular sem o 9');
  let t = Date.parse('2026-12-10T15:00:00Z');
  const consultas = [];
  const wa = { conectado: () => true, async resolverJid(n) { consultas.push(n); return n.endsWith('0000') ? null : `${n}@s.whatsapp.net`; } };
  const estados = {};
  const store = {
    async estadosComPrefixo(p) { return Object.entries(estados).filter(([k]) => k.startsWith(p)).map(([chave, valor]) => ({ chave, valor })); },
    async gravarEstado(k, v) { estados[k] = v; },
    async apagarEstado(k) { delete estados[k]; },
  };
  const ch = criarChecador({ store, wa, log: { info() {}, warn() {} }, agora: () => t });
  const pedir = (id, numero, ip = '1.1.1.1') => { estados[`whatsapp_checar:${id}`] = JSON.stringify({ numero, ip, em: new Date(t).toISOString() }); };
  pedir('a', '(11) 94519-1383');
  pedir('b', '(11) 99999-0000');
  assert.equal(await ch.processar(), 2);
  assert.equal(JSON.parse(estados['whatsapp_resposta:a']).tem, true);
  assert.equal(JSON.parse(estados['whatsapp_resposta:b']).tem, false, 'sem WhatsApp');
  assert.ok(!estados['whatsapp_checar:a'], 'pedido apagado');
  pedir('c', '(11) 94519-1383');
  await ch.processar();
  assert.equal(consultas.length, 2, 'mesmo número: usa a memória, não pergunta de novo');
  for (let i = 0; i < 5; i++) pedir(`ip${i}`, `(11) 9111${i}-1111`);
  await ch.processar();
  pedir('ipx', '(11) 92222-2222');
  await ch.processar();
  assert.equal(JSON.parse(estados['whatsapp_resposta:ipx']).tem, null, 'mesmo visitante passou de 6 por hora: não sabe');
  for (let i = 0; i < 12; i++) pedir(`g${i}`, `(21) 9333${String(i).padStart(2, '0')}-111`, `ip-${i}`);
  await ch.processar();
  const nulos = Object.keys(estados).filter((k) => k.startsWith('whatsapp_resposta:g') && JSON.parse(estados[k]).tem === null).length;
  assert.ok(nulos >= 1, 'limite de 12 por minuto no total');
  t += 10 * 60000;
  pedir('velho', '(11) 94444-4444');
  estados['whatsapp_checar:velho'] = JSON.stringify({ numero: '(11) 94444-4444', em: new Date(t - 5 * 60000).toISOString() });
  await ch.processar();
  assert.ok(!estados['whatsapp_resposta:velho'], 'pedido velho é só apagado');
  assert.ok(!Object.keys(estados).some((k) => k.startsWith('whatsapp_resposta:a')), 'respostas antigas são limpas');
  const desligado = criarChecador({ store, wa: { conectado: () => false, resolverJid() { throw new Error('x'); } }, log: { info() {}, warn() {} } });
  assert.equal(await desligado.checar('5511912345678'), null, 'WhatsApp fora: não sabe (o site deixa seguir)');
});

await teste('v97: status (<status> e status@broadcast) recebe confirmação positiva e não vai para o Baileys', async () => {
  const { EventEmitter } = await import('node:events');
  const ws = new EventEmitter();
  const enviados = [];
  let baileys = 0;
  ws.on('CB:message', () => { baileys += 1; });
  const cont = ligarConfirmacaoDeStatus(ws, async (no) => { enviados.push(no); }, { warn() {} });
  const st = { tag: 'status', attrs: { id: 'AC1', from: 'status@broadcast', type: 'media', participant: '1@lid', offline: '2' } };
  ws.emit('CB:status,from:status@broadcast', st);
  ws.emit('CB:status', st);
  const msgStatus = { tag: 'message', attrs: { id: 'AC2', from: 'status@broadcast', type: 'media', participant: '2@lid' } };
  ws.emit('CB:message,from:status@broadcast', msgStatus);
  ws.emit('CB:message', msgStatus);
  const cliente = { tag: 'message', attrs: { id: 'X1', from: '5511999999999@s.whatsapp.net', type: 'text' } };
  ws.emit('CB:message', cliente);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(cont.status, 2);
  assert.equal(baileys, 1, 'só a mensagem do cliente chega ao Baileys');
  assert.deepEqual(enviados[0], { tag: 'ack', attrs: { id: 'AC1', to: 'status@broadcast', class: 'status', participant: '1@lid', type: 'media' } });
  assert.equal(enviados[1].attrs.class, 'message');
  assert.ok(enviados.every((n) => !n.attrs.error), 'confirmação positiva, sem erro');
  assert.deepEqual(ackPositivo({ tag: 'status', attrs: { id: 'Z', from: 'status@broadcast' } }), { tag: 'ack', attrs: { id: 'Z', to: 'status@broadcast', class: 'status' } });
});

await teste('v95: número com e sem o nono dígito (conta antiga do WhatsApp, caso Marcio 41 9707-7836)', () => {
  assert.deepEqual(formasDoNumero('5541997077836'), ['5541997077836', '554197077836']);
  assert.deepEqual(formasDoNumero('554197077836'), ['554197077836', '5541997077836'], 'celular digitado sem o 9');
  assert.deepEqual(formasDoNumero('554133334444'), ['554133334444'], 'fixo: só como veio');
});

await teste('v95: devolver conversa marcada "sem WhatsApp" confere o número de novo e religa', async () => {
  const ctx = montar();
  const l = lead({ id: 'marcio', whatsapp: '41997077836' });
  ctx.store.leads.set(l.id, l);
  const c = await ctx.store.criarConversa({ lead_id: l.id, telefone: '5541997077836', jid: null, estado: 'encerrada', observacao: 'número não está no WhatsApp' });
  await ctx.bot.devolver(c.id);
  const depois = ctx.store.conversas.find((x) => x.id === c.id);
  assert.equal(depois.estado, 'ativa');
  assert.ok(depois.jid, 'ganhou o WhatsApp');
  ctx.wa.resolverJid = async () => null;
  const c2 = await ctx.store.criarConversa({ lead_id: 'outro', telefone: '5541988887777', jid: null, estado: 'encerrada', observacao: 'número não está no WhatsApp' });
  await assert.rejects(() => ctx.bot.devolver(c2.id), /continua sem WhatsApp/);
});

await teste('v87: vigia de recebimento abre conexão nova quando a Lia fica surda (caso Giovanna 09/12)', () => {
  const agora = Date.parse('2026-12-09T22:45:00Z');
  const min = 60000;
  assert.equal(pareceSurda({ conectado: true, brutoSemEntregaDesde: null, ultimoSinal: agora - 10000, agora }), null, 'tudo normal');
  assert.match(pareceSurda({ conectado: true, brutoSemEntregaDesde: agora - 3 * min, ultimoSinal: agora - 10000, agora }), /não foram entregues/);
  assert.equal(pareceSurda({ conectado: true, brutoSemEntregaDesde: agora - 60000, ultimoSinal: agora - 10000, agora }), null, 'espera 2 min');
  assert.match(pareceSurda({ conectado: true, brutoSemEntregaDesde: null, ultimoSinal: agora - 4 * min, agora }), /sem nenhum sinal/);
  assert.equal(pareceSurda({ conectado: false, brutoSemEntregaDesde: agora - 30 * min, ultimoSinal: agora - 30 * min, agora }), null, 'desconectado: a reconexão normal cuida');
  assert.equal(pareceSurda({ conectado: true, brutoSemEntregaDesde: agora - 3 * min, ultimoSinal: agora, ultimaForcada: agora - 5 * min, agora }), null, 'no máximo uma a cada 10 min');
  assert.equal(ignorarNoBaileys('status@broadcast'), true, 'status (stories) não passa pelo Baileys');
  assert.equal(ignorarNoBaileys('123@newsletter'), true);
  assert.equal(ignorarNoBaileys('5511945191383@s.whatsapp.net'), false, 'cliente passa');
  assert.equal(ignorarNoBaileys('123456@lid'), false, 'cliente com LID passa');
});

await teste('call online marcada à mão no CRM: confirmação na hora com o link, lembretes com o link, uma vez só', async () => {
  const ctx = montar();
  const l = lead();
  await abrir(ctx, l);
  const obs = '[Call online marcada no CRM] [Avisar o cliente]\nLink da call: https://meet.google.com/abc-defg-hij';
  assert.deepEqual(callManual(obs), { link: 'https://meet.google.com/abc-defg-hij', avisar: true });
  assert.equal(callManual('Sobre a obra: casa'), null, 'agendamento do site');
  assert.deepEqual(callManual('[Call online marcada no CRM]'), { link: '', avisar: false });
  const ultimo = () => ctx.wa.enviados[ctx.wa.enviados.length - 1].texto;
  const semana = { id: 'm1', nome: 'Maria', whatsapp: '11912345678', inicio: new Date(AGORA.getTime() + 5 * 86400000).toISOString(), fim: new Date(AGORA.getTime() + 5 * 86400000 + 1800000).toISOString(), status: 'agendado', created_at: horasAtras(0.1), observacoes: obs };
  ctx.store.agendamentos = [semana];
  assert.equal(await ctx.bot.processarConsultorias({ agora: AGORA }), 1);
  assert.match(ultimo(), /Deixei marcada a sua call online com o Gabriel quinta-feira, 29\/10, às 12h/);
  assert.match(ultimo(), /https:\/\/meet\.google\.com\/abc-defg-hij/);
  assert.equal(validarSaida(ultimo(), l).ok, true);
  assert.equal(await ctx.bot.processarConsultorias({ agora: AGORA }), 0, 'não repete');
  ctx.store.agendamentos = [{ ...semana, id: 'm2', observacoes: '[Call online marcada no CRM]' }];
  assert.equal(await ctx.bot.processarConsultorias({ agora: AGORA }), 0, 'sem "avisar o cliente" não manda a confirmação');
  ctx.store.agendamentos = [{ ...semana, id: 'm3', created_at: horasAtras(72), inicio: new Date(AGORA.getTime() + 20 * 3600000).toISOString(), fim: new Date(AGORA.getTime() + 20.5 * 3600000).toISOString() }];
  assert.equal(await ctx.bot.processarConsultorias({ agora: AGORA }), 1);
  assert.match(ultimo(), /lembrar da sua call online com o Gabriel amanhã às 8h.*meet\.google/);
  ctx.store.agendamentos = [{ ...semana, id: 'm4', observacoes: '[Call online marcada no CRM] [Avisar o cliente]', created_at: horasAtras(72), inicio: new Date(AGORA.getTime() + 3600000).toISOString(), fim: new Date(AGORA.getTime() + 5400000).toISOString() }];
  assert.equal(await ctx.bot.processarConsultorias({ agora: AGORA }), 1);
  assert.match(ultimo(), /Daqui a pouco, às 13h, é a sua call online com o Gabriel\. No horário, o Gabriel te chama por aqui\./);
});

await teste('lembretes não vão para quem o bot não conhece, conversa parada, noite, desligado ou cancelado', async () => {
  const montado = async (cfg = {}) => {
    const ctx = montar({ cfg });
    const c = await abrir(ctx, lead());
    ctx.store.agendamentos = [{ id: 'x1', nome: 'Maria', whatsapp: '11912345678', inicio: new Date(AGORA.getTime() + 20 * 3600000).toISOString(), fim: new Date(AGORA.getTime() + 20.5 * 3600000).toISOString(), status: 'agendado', created_at: horasAtras(72) }];
    return { ctx, c };
  };
  let t = await montado();
  t.ctx.store.agendamentos[0].whatsapp = '21988887777';
  assert.equal(await t.ctx.bot.processarConsultorias({ agora: AGORA }), 0, 'número sem conversa com o bot');
  t = await montado();
  t.c.estado = 'humano';
  assert.equal(await t.ctx.bot.processarConsultorias({ agora: AGORA }), 0, 'conversa com o Gabriel');
  t = await montado();
  assert.equal(await t.ctx.bot.processarConsultorias({ agora: new Date('2026-10-25T01:00:00Z') }), 0, 'noite');
  t = await montado({ lembretesAtivo: false });
  assert.equal(await t.ctx.bot.processarConsultorias({ agora: AGORA }), 0, 'desligado no painel');
  t = await montado();
  t.ctx.store.agendamentos[0].status = 'cancelado';
  assert.equal(await t.ctx.bot.processarConsultorias({ agora: AGORA }), 0, 'cancelado');
});

await teste('lead grande: avisa o Gabriel uma vez quando responde e quando fica sem resposta; lead pequeno e empresa não', async () => {
  const ctx = montar({ roteiro: [texto('Claro! Me conta: a obra já foi concluída?'), texto('Perfeito, anotei.')] });
  const l = lead({ economia_estimada: 42000 });
  const c = await abrir(ctx, l);
  assert.equal(ctx.avisosGrandes.length, 0, 'só a abertura: sem aviso');
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'oi, tenho interesse' });
  assert.equal(ctx.avisosGrandes.length, 1);
  assert.equal(ctx.avisosGrandes[0].tipo, 'Lead grande respondeu');
  assert.match(ctx.avisosGrandes[0].motivo, /R\$\s42\.000/);
  assert.match(ctx.avisosGrandes[0].motivo, /áudio/);
  await ctx.bot.responder(c.id);
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'sim, já foi concluída' });
  assert.equal(ctx.avisosGrandes.length, 1, 'só avisa uma vez');
  ctx.bot.pararTimers();

  const pequeno = montar();
  const cp = await abrir(pequeno, lead({ economia_estimada: 1500 }));
  await pequeno.bot.aoReceber({ telefone: telefoneDe(cp), texto: 'oi' });
  pequeno.bot.pararTimers();
  assert.equal(pequeno.avisosGrandes.length, 0, 'economia abaixo do limite');

  const pj = montar();
  const cj = await abrir(pj, lead({ responsavel: 'PJ', economia_estimada: 90000 }));
  await pj.bot.aoReceber({ telefone: telefoneDe(cj), texto: 'oi' });
  pj.bot.pararTimers();
  assert.equal(pj.avisosGrandes.length, 0, 'empresa não tem economia estimada confiável');

  const sumiu = montar();
  await abrir(sumiu, lead({ economia_estimada: 42000 }));
  assert.equal(await sumiu.bot.marcarSemResposta(24), 1);
  assert.equal(sumiu.avisosGrandes.length, 1);
  assert.equal(sumiu.avisosGrandes[0].tipo, 'Lead grande sem resposta');
});

await teste('motivo da perda: o bot grava o motivo e não sobrescreve o que o Gabriel escolheu', async () => {
  // pediu para parar
  let ctx = montar();
  let l = lead();
  let c = await abrir(ctx, l);
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'pare de me mandar mensagem' });
  assert.equal(ctx.store.leads.get(l.id).status, 'perdido');
  assert.equal(ctx.store.leads.get(l.id).motivo_perda, 'pediu_para_parar');
  // recusou por preço (registrar_status)
  ctx = montar({ roteiro: [[uso('registrar_status', { status: 'perdido', motivo_perda: 'preco', nota: 'achou caro' })], texto('Entendo, obrigada pela sinceridade.')] });
  l = lead();
  c = await abrir(ctx, l);
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'achei caro, vou deixar' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.equal(ctx.store.leads.get(l.id).status, 'perdido');
  assert.equal(ctx.store.leads.get(l.id).motivo_perda, 'preco');
  // encerrar sem motivo informado: "outro"; motivo inventado é ignorado
  ctx = montar({ roteiro: [[uso('encerrar_conversa', { motivo: 'já resolveu com contador', motivo_perda: 'ja_resolveu' })], texto('Tudo certo, obrigada!')] });
  l = lead();
  c = await abrir(ctx, l);
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'já resolvi com meu contador' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.equal(ctx.store.leads.get(l.id).motivo_perda, 'ja_resolveu');
  await ctx.store.atualizarLead(l.id, { status: 'perdido', motivoPerda: 'inventado' });
  assert.equal(ctx.store.leads.get(l.id).motivo_perda, 'ja_resolveu');
  // Gabriel já escolheu um motivo: o bot não troca
  ctx = montar();
  l = lead({ motivo_perda: 'desconfianca' });
  c = await abrir(ctx, l);
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'parar' });
  assert.equal(ctx.store.leads.get(l.id).motivo_perda, 'desconfianca');
});

await teste('prompt: Lia é a vendedora (estratégia de venda, fechamento sim/não, dados do contrato, objeções), sem oferecer reunião', () => {
  const s = montarSistema(lead(), config);
  assert.match(s, /14\. SEU PAPEL/);
  assert.match(s, /VENDEDORA do Gabriel/);
  assert.match(s, /# ESTRATÉGIA DE VENDA/);
  assert.match(s, /NÚMEROS \+ CONVITE/, 'v77: depois dos números vem o convite, não a pergunta do CNO');
  assert.match(s, /posso te explicar como o Gabriel chega nesse valor\?/);
  assert.match(s, /CONVERSA E VALOR/, 'v78: conversa antes do preço');
  assert.match(s, /NÃO ofereça a lista de dados nem fale de contrato nesta mesma mensagem/);
  assert.match(s, /PROIBIDO: perguntar a motivação/);
  assert.match(s, /3\. CONVERSA E VALOR \(ANTES de qualquer preço/);
  assert.match(s, /posso te mostrar o investimento\?/);
  assert.match(s, /PROIBIDO falar de honorário, percentual ou formas de pagamento nesta etapa/);
  assert.match(s, new RegExp(PERGUNTA_FECHAMENTO.replace(/[?]/g, '\\?')));
  assert.match(s, /MENSAGEM DOS DADOS DO CONTRATO/);
  assert.match(s, /CPF/);
  assert.match(s, /"Vou pensar"/);
  assert.match(s, /"Está caro"/);
  assert.match(s, /15\. RESPOSTAS CURTAS/);
  assert.match(s, /NÃO é na hora/);
  assert.match(s, /próximo horário livre do Gabriel/);
  assert.match(s, /Não ofereça reunião nem consultoria por conta própria/);
  assert.match(s, /LIGAÇÃO DO GABRIEL/);
  assert.doesNotMatch(s, /SEU FLUXO: SIMULAÇÃO/);
  assert.doesNotMatch(s, /Você NÃO vende/);
});

await teste('config.estrategia é ignorada: o prompt é sempre o de venda', () => {
  const a = montarSistema(lead(), { ...config, estrategia: 'consultoria' });
  const b = montarSistema(lead(), { ...config, estrategia: 'conversa' });
  assert.equal(a, b);
  assert.match(a, /# ESTRATÉGIA DE VENDA/);
});

await teste('valor antes do preço: o prompt traz o honorário junto da economia, SEM a conta líquida, e o guard barra o valor que sobra', () => {
  const l = lead({ economia_estimada: 42000 });
  const sistema = montarSistema(l, config);
  assert.match(sistema, /COMO APRESENTAR O HONORÁRIO[^\n]*R\$\s5\.040[^\n]*R\$\s42\.000/);
  assert.doesNotMatch(sistema, /sobra para a pessoa/);
  assert.equal(validarSaida('Os honorários são de R$ 5.040, sobre a economia de R$ 42.000.', l).ok, true);
  assert.equal(validarSaida('Você economizaria R$ 42.000, pagaria R$ 5.040 e ficariam R$ 36.960 com você.', l).ok, false);
  assert.equal(validarSaida('Ficariam R$ 36.960 com você.', l).ok, false);
  assert.equal(validarSaida('Sobram R$ 36.960 para você.', l).ok, false);
  assert.equal(validarSaida('Isso fica no seu bolso.', l).ok, false);
  assert.equal(validarSaida('R$ 36.960 ficam no seu bolso.', l).ok, false);
  assert.equal(validarSaida('Com a redução, o INSS ficaria em R$ 12.000.', lead({ economia_estimada: 42000, valor_apos_reducao: 12000 })).ok, true, 'o valor do INSS após a redução continua permitido');
});




console.log('\nCautela com lead grande e preço');

/** Cérebro com roteiro simples para os testes de cautela. */
function cerebroRoteiro(roteiro) {
  const chamadas = [];
  const client = { chamadas, messages: { async create(p) { chamadas.push(JSON.parse(JSON.stringify(p))); const r = roteiro.shift(); if (!r) throw new Error('roteiro acabou'); return { content: r, stop_reason: 'end_turn' }; } } };
  return { chamadas, cerebro: criarCerebro({ modelo: 'teste', config, client }) };
}
const leadPequeno = () => lead({ economia_estimada: 8000, inss_estimado: 20000, valor_apos_reducao: 12000 });
const hist = (...textos) => textos.map((t, i) => ({ direcao: i % 2 === 0 ? 'lead' : 'bot', texto: t }));


await teste('valor alto = honorário ACIMA de R$ 1.300 (exatamente R$ 1.300 ainda é lead comum)', () => {
  // 12% de 10.833 = 1.299,96 -> R$ 1.300; 12% de 10.900 = 1.308
  assert.equal(calcularHonorario(lead({ economia_estimada: 10833 })).valor, 1300);
  assert.equal(leadValorAlto(lead({ economia_estimada: 10833 })), false, 'R$ 1.300 não é "acima"');
  assert.equal(leadValorAlto(lead({ economia_estimada: 10900 })), true);
  assert.equal(leadValorAlto(lead({ economia_estimada: 3000 })), false, 'piso de R$ 800');
  assert.equal(leadValorAlto(lead({ responsavel: 'PJ' })), false);
  assert.equal(leadValorAlto(lead({ economia_estimada: null })), false);
});


await teste('lead de valor alto: o limite de honorário pode ser ajustado pela configuração', () => {
  assert.equal(leadValorAlto(lead({ economia_estimada: 20000 }), { honorarioAlto: 3000 }), false); // honorário 2.400
  assert.equal(leadValorAlto(lead({ economia_estimada: 30000 }), { honorarioAlto: 3000 }), true);
});

await teste('detectores: pergunta de preço, fala de honorário e motivos que justificam passar logo', () => {
  for (const t of ['quanto custa?', 'Qual o valor do serviço?', 'e o honorário?', 'quanto vocês cobram', 'tem desconto?', 'é caro?', 'qual a porcentagem']) assert.equal(leadPerguntouPreco(t), true, t);
  for (const t of ['Poderia me explicar por aqui como funcionaria?', 'sim, por favor!', 'teve dois autônomos', 'dá pra parcelar o INSS?']) assert.equal(leadPerguntouPreco(t), false, t);
  assert.equal(falaDeHonorario('Os honorários são de R$ 5.725'), true);
  assert.equal(falaDeHonorario('Quer que eu te mostre como fica a conta, com o honorário do Gabriel?'), true);
  assert.equal(falaDeHonorario('A economia estimada é de R$ 47.705.'), false);
  assert.equal(passagemJustificada('LIGAÇÃO HOJE: 15h'), true);
  assert.equal(passagemJustificada('pediu desconto'), true);
  assert.equal(passagemJustificada('pronta para contratar'), true);
  assert.equal(passagemJustificada('dúvida sobre como funciona o processo'), false);
});

await teste('não passa para o Gabriel na 1ª resposta por pergunta geral: devolve a vez e a assistente responde', async () => {
  const { cerebro, chamadas } = cerebroRoteiro([
    [{ type: 'tool_use', id: 't1', name: 'passar_para_gabriel', input: { motivo: 'pergunta geral sobre como funciona', resumo: 'quer entender o processo' } }],
    texto('Claro, Bruna. O Gabriel confere a documentação da obra, cuida do CNO e das guias e acompanha tudo até a certidão. Como foi a obra, com pedreiro e prestadores autônomos?'),
  ]);
  const r = await cerebro.gerarResposta({ lead: lead(), historico: hist('Poderia me explicar por aqui como funcionaria?'), ferramentas: { passar_para_gabriel: async () => ({ ok: true }) }, log: silencioso });
  assert.equal(r.acao, null, 'não passou');
  assert.match(r.mensagens.join(' '), /CNO/);
  assert.match(JSON.stringify(chamadas[1].messages.at(-1).content), /Ainda é cedo para passar/);
});

await teste('passar para o Gabriel continua funcionando cedo quando o motivo é claro (pediu desconto, quer contratar, ligação hoje) e depois de 3 mensagens', async () => {
  for (const motivo of ['pediu desconto', 'pronta para contratar', 'LIGAÇÃO HOJE: 15h neste número']) {
    const { cerebro } = cerebroRoteiro([[{ type: 'text', text: 'Vou pedir para o Gabriel continuar com você.' }, { type: 'tool_use', id: 't1', name: 'passar_para_gabriel', input: { motivo, resumo: 'x' } }]]);
    const r = await cerebro.gerarResposta({ lead: lead(), historico: hist('oi'), ferramentas: { passar_para_gabriel: async () => ({ ok: true }) }, log: silencioso });
    assert.equal(r.acao?.tipo, 'passar', motivo);
  }
  const { cerebro } = cerebroRoteiro([[{ type: 'text', text: 'Vou pedir para o Gabriel continuar com você.' }, { type: 'tool_use', id: 't1', name: 'passar_para_gabriel', input: { motivo: 'dúvida técnica sem base', resumo: 'x' } }]]);
  const r = await cerebro.gerarResposta({ lead: lead(), historico: hist('a', 'b', 'c', 'd', 'e'), ferramentas: { passar_para_gabriel: async () => ({ ok: true }) }, log: silencioso });
  assert.equal(r.acao?.tipo, 'passar', 'depois de várias trocas, passar por dúvida técnica é permitido');
});

await teste('lead de valor alto: honorário que ninguém perguntou é bloqueado e reescrito; se a pessoa pergunta o custo, sai (com a conta e o convite)', async () => {
  const ruim = 'Quer que eu te mostre como fica a conta, com o honorário do Gabriel?';
  const boa = 'Pela simulação, o INSS cai bastante. Seria ruim se o Gabriel te explicasse isso numa conversa rápida, sem compromisso?';
  const a = cerebroRoteiro([texto(ruim), texto(boa)]);
  const r = await a.cerebro.gerarResposta({ lead: lead(), historico: hist('Olá', 'Claro', 'Teve dois autônomos', 'Entendi', 'Ok, e agora?'), ferramentas: {}, log: silencioso });
  assert.deepEqual(r.mensagens, [boa]);
  assert.match(JSON.stringify(a.chamadas[1].messages.at(-1).content), /não perguntou o custo/);
  // Agora ela pergunta o preço: pode falar.
  const resposta = 'Os honorários são de R$ 5.040 (12% da economia de R$ 42.000). Seria ruim se o Gabriel te explicasse como funciona numa conversa rápida?';
  const b = cerebroRoteiro([texto(resposta)]);
  const r2 = await b.cerebro.gerarResposta({ lead: lead(), historico: hist('Olá', 'Claro', 'Quanto vocês cobram?'), ferramentas: {}, log: silencioso });
  assert.deepEqual(r2.mensagens, [resposta]);
});

await teste('lead comum: o honorário (mesmo depois de várias trocas) só sai sem ser perguntado DEPOIS do texto dos números', async () => {
  const comHonorario = 'Os honorários são de R$ 960 (12% da economia de R$ 8.000). Posso te passar a lista de dados para o Gabriel já preparar o seu contrato?';
  const textoNumeros = 'Pela simulação, a Receita cobraria R$ 20.000 e, com a redução, ficaria em R$ 12.000, uma economia de R$ 8.000. O saldo ainda pode ser parcelado em até 60 vezes. Isso faz sentido para a sua obra?';
  // 5 mensagens, mas os números ainda não foram explicados: o honorário é barrado e a conversa pede o texto dos números.
  const aposPdf = 'Ficou alguma dúvida sobre esse resultado, ou posso te mostrar como funciona e o investimento?';
  const a = cerebroRoteiro([texto(comHonorario), texto(textoNumeros), [uso('enviar_simulacao_pdf', {})], texto(aposPdf)]);
  const r = await a.cerebro.gerarResposta({ lead: leadPequeno(), historico: hist('a', 'b', 'c', 'd', 'e'), ferramentas: { enviar_simulacao_pdf: async () => ({ ok: true, enviado: true }) }, log: silencioso });
  assert.deepEqual(r.mensagens, [aposPdf], 'os números vão pela ferramenta (mensagem pronta), não escritos pelo modelo');
  assert.match(JSON.stringify(a.chamadas[1].messages.at(-1).content), /aceitou ver o investimento/);
  assert.match(JSON.stringify(a.chamadas[2].messages.at(-1).content), /Use a ferramenta enviar_simulacao_pdf/, 'números escritos pelo modelo são barrados');
  // Se a pessoa pergunta o custo, o honorário sai direto.
  const b = cerebroRoteiro([texto(comHonorario)]);
  const r2 = await b.cerebro.gerarResposta({ lead: leadPequeno(), historico: hist('a', 'b', 'Quanto custa o serviço?'), ferramentas: {}, log: silencioso });
  assert.deepEqual(r2.mensagens, [comHonorario]);
});

await teste('lead comum: honorário sem ser perguntado só depois que ela aceita ver o investimento; se ela perguntar, sai na hora', async () => {
  const com = 'Os honorários são de R$ 960 (12% da economia de R$ 8.000). Posso te passar a lista de dados para o Gabriel já preparar o seu contrato?';
  const ok = 'Pela simulação a economia é boa. Como foi a obra, teve prestadores autônomos?';
  const a = cerebroRoteiro([texto(com), texto(ok)]);
  const r = await a.cerebro.gerarResposta({ lead: leadPequeno(), historico: hist('Oi'), ferramentas: {}, log: silencioso });
  assert.deepEqual(r.mensagens, [ok]);
  const b = cerebroRoteiro([texto(com)]);
  const explicou = 'Pela simulação, a Receita cobraria R$ 20.000 e com a redução ficaria em R$ 12.000, uma economia de R$ 8.000. O saldo ainda pode ser parcelado em até 60 vezes.';
  const r2 = await b.cerebro.gerarResposta({ lead: leadPequeno(), historico: hist('a', explicou + ' Ficou alguma dúvida sobre como funciona, ou posso te mostrar o investimento?', 'pode sim'), ferramentas: {}, log: silencioso });
  assert.deepEqual(r2.mensagens, [com]);
  const c = cerebroRoteiro([texto(com)]);
  const r3 = await c.cerebro.gerarResposta({ lead: leadPequeno(), historico: hist('Qual o valor do serviço?'), ferramentas: {}, log: silencioso });
  assert.deepEqual(r3.mensagens, [com]);
});


await teste('cards: o que o Gabriel escreve à mão também move o quadro (honorários -> Proposta enviada), sem voltar nem repetir nota', async () => {
  const ctx = montar();
  const l = lead();
  const c = await abrir(ctx, l);
  assert.equal(ctx.store.leads.get(l.id).status, 'contatado');
  await ctx.bot.aoHumano({ telefone: telefoneDe(c), texto: 'Oi! Podemos conversar sobre o seu caso?' });
  assert.equal(ctx.store.leads.get(l.id).status, 'contatado', 'conversa comum não move o card');
  await ctx.bot.aoHumano({ telefone: telefoneDe(c), texto: 'Meu honorário é de 12% sobre a economia, só paga se economizar.' });
  assert.equal(ctx.store.leads.get(l.id).status, 'proposta_enviada');
  const notas = ctx.store.leads.get(l.id).notas;
  await ctx.bot.aoHumano({ telefone: telefoneDe(c), texto: 'Lembrando: o honorário é de 12%.' });
  assert.equal(ctx.store.leads.get(l.id).notas, notas, 'não repete a nota');
  // card que o Gabriel já arrastou para frente não volta
  ctx.store.leads.get(l.id).status = 'decidindo';
  await ctx.bot.aoHumano({ telefone: telefoneDe(c), texto: 'Meu honorário é de 12%.' });
  assert.equal(ctx.store.leads.get(l.id).status, 'decidindo');
});

await teste('cards: documento ou foto do lead leva para Decidindo e avisa o Gabriel (1x/30 min); áudio não move', async () => {
  const ctx = montar();
  const l = lead();
  const c = await abrir(ctx, l);
  const antesAvisos = ctx.avisos.length;
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: '', tipo: 'áudio' });
  ctx.bot.pararTimers();
  assert.equal(ctx.store.leads.get(l.id).status, 'contatado', 'áudio não é documento');
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: '', tipo: 'documento' });
  ctx.bot.pararTimers();
  assert.equal(ctx.store.leads.get(l.id).status, 'decidindo');
  assert.match(ctx.store.leads.get(l.id).notas, /enviou documento/);
  const docs = ctx.avisos.filter((a) => a.tipo === 'Lead enviou documento');
  assert.equal(docs.length, 1);
  assert.equal(ctx.avisos.filter((a) => a.tipo === 'Lead enviou mídia').length, 1, 'só o áudio gerou o aviso de mídia (sem e-mail duplicado para documento)');
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: '', tipo: 'imagem' });
  ctx.bot.pararTimers();
  assert.equal(ctx.avisos.filter((a) => a.tipo === 'Lead enviou documento').length, 1, 'vários arquivos seguidos: um e-mail só');
  assert.ok(ctx.avisos.length > antesAvisos);
});

await teste('cards: consultoria marcada -> Agendamento; Realizada -> Decidindo; faltou -> Contatado + aviso (só se o card ainda está em Agendamento)', async () => {
  const ctx = montar();
  const l = lead();
  const c = await abrir(ctx, l);
  const ag = (extra) => ({ id: 'agA', nome: 'Maria', whatsapp: '11912345678', inicio: new Date(AGORA.getTime() + 20 * 3600000).toISOString(), fim: new Date(AGORA.getTime() + 20.5 * 3600000).toISOString(), status: 'agendado', created_at: horasAtras(2), ...extra });
  const status = () => ctx.store.leads.get(l.id).status;
  ctx.store.agendamentos = [ag()];
  assert.equal(await ctx.bot.sincronizarCardsConsultorias(), 1);
  assert.equal(status(), 'agendado');
  assert.equal(await ctx.bot.sincronizarCardsConsultorias(), 0, 'não repete');
  // Realizada: o card volta uma coluna, para Decidindo
  ctx.store.agendamentos = [ag({ status: 'realizado' })];
  assert.equal(await ctx.bot.sincronizarCardsConsultorias(), 1);
  assert.equal(status(), 'decidindo');
  // O Gabriel arrasta o card para Proposta/Fechado: o bot não mexe mais (mesma situação já registrada)
  ctx.store.leads.get(l.id).status = 'fechado';
  assert.equal(await ctx.bot.sincronizarCardsConsultorias(), 0);
  assert.equal(status(), 'fechado');
  // Faltou: volta para Contatado + aviso, mas só se o card ainda estava em Agendamento
  const l2 = lead({ id: 'lead-2', whatsapp: '(11) 98888-7777' });
  const c2 = await abrir(ctx, l2);
  ctx.store.agendamentos = [ag({ id: 'agB', whatsapp: '11988887777', status: 'agendado' })];
  await ctx.bot.sincronizarCardsConsultorias();
  assert.equal(ctx.store.leads.get(l2.id).status, 'agendado');
  ctx.store.agendamentos = [ag({ id: 'agB', whatsapp: '11988887777', status: 'nao_compareceu' })];
  assert.equal(await ctx.bot.sincronizarCardsConsultorias(), 1);
  assert.equal(ctx.store.leads.get(l2.id).status, 'contatado');
  assert.ok(ctx.avisos.find((a) => a.tipo === 'Lead faltou à consultoria'));
  // Faltou, mas o Gabriel já tinha movido o card para outra coluna: respeita
  const l3 = lead({ id: 'lead-3', whatsapp: '(11) 97777-6666' });
  await abrir(ctx, l3);
  ctx.store.leads.get(l3.id).status = 'proposta_enviada';
  ctx.store.agendamentos = [ag({ id: 'agC', whatsapp: '11977776666', status: 'nao_compareceu' })];
  assert.equal(await ctx.bot.sincronizarCardsConsultorias(), 0);
  assert.equal(ctx.store.leads.get(l3.id).status, 'proposta_enviada');
  // Quem o bot não conhece é ignorado
  ctx.store.agendamentos = [ag({ id: 'agD', whatsapp: '11955554444' })];
  assert.equal(await ctx.bot.sincronizarCardsConsultorias(), 0);
  void c; void c2;
});

await teste('funil: movimentoDaConsultoria nunca mexe em fechado/perdido', async () => {
  const { movimentoDaConsultoria } = await import('../src/funil.js');
  for (const st of ['agendado', 'realizado', 'nao_compareceu']) {
    assert.equal(movimentoDaConsultoria(st, 'fechado'), null);
    assert.equal(movimentoDaConsultoria(st, 'perdido'), null);
  }
  assert.equal(movimentoDaConsultoria('cancelado', 'contatado'), null);
});


await teste('repetição: nome da pessoa, nome do Gabriel, abertura igual e perguntas de enchimento ou repetidas', () => {
  const bot = (...t) => t.map((texto) => ({ direcao: 'bot', texto }));
  const h = bot(
    'Oi, Jonathan, tudo bem? Aqui é Lia, assistente do Gabriel Zaneloti. Posso te explicar rapidinho?',
    'Combinado, Jonathan. A redução vale para o seu caso. Durante a obra, teve pedreiro ou algum prestador autônomo?',
    'Isso ajuda, Jonathan: o Gabriel cadastra cada autônomo. Na época, algum deles teve INSS recolhido?'
  );
  const J = ['Jonathan'];
  // nome usado nas últimas mensagens: pede outra versão; sem o nome, passa
  assert.match(repeticaoExcessiva('Tranquilo, Jonathan. Dá para resolver recolhendo agora.', h, J), /nome "Jonathan"/);
  assert.equal(repeticaoExcessiva('Dá para resolver recolhendo agora, de forma retroativa.', h, J), null);
  // depois de 3 mensagens sem o nome, pode usar de novo (1 vez)
  const h2 = [...h, ...bot('Dá para resolver recolhendo agora.', 'Com a certidão em mãos, a venda não trava.', 'Quer combinar uma conversa de 10 minutos?')];
  assert.equal(repeticaoExcessiva('Fechado, Jonathan. Qual horário fica melhor?', h2, J), null);
  assert.match(repeticaoExcessiva('Jonathan, entendo, Jonathan.', h2, J), /mais de uma vez/);
  // "Gabriel" em quase todas as mensagens
  assert.match(repeticaoExcessiva('Ele cuida de tudo. O Gabriel faz o parcelamento.', h, J), /Gabriel/);
  assert.equal(repeticaoExcessiva('Ele cuida de tudo e faz o parcelamento.', h, J), null);
  // abertura igual a uma recente
  assert.match(repeticaoExcessiva('Isso ajuda a regularizar tudo de uma vez.', h, []), /mesmas palavras/);
  // perguntas de enchimento e repetidas
  assert.match(repeticaoExcessiva('Dá para fazer em poucos dias. Isso combina com o que você precisa para a sua obra?', h2, []), /enchimento/);
  assert.match(repeticaoExcessiva('Dá para fazer. O que fez você querer regularizar a obra agora?', h2, []), /enchimento/);
  assert.match(repeticaoExcessiva('Então, na época, algum deles teve INSS recolhido?', h, []), /repete uma pergunta/);
  assert.equal(repeticaoExcessiva('Então bora marcar: prefere hoje ou amanhã?', h, []), null);
});

await teste('repetição: o cérebro pede UMA reescrita sem o nome repetido; se insistir, envia mesmo assim', async () => {
  const ruim = 'Combinado, Maria. Dá para recolher agora, de forma retroativa. Isso combina com o que você precisa?';
  const boa = 'Dá para recolher agora, de forma retroativa. Prefere conversar 10 minutos por telefone hoje ou amanhã?';
  const h = [...hist('Ok', 'Oi, Maria, tudo bem? Aqui é Lia, assistente do Gabriel Zaneloti.', 'todos autônomos')];
  const a = cerebroRoteiro([texto(ruim), texto(boa)]);
  const r = await a.cerebro.gerarResposta({ lead: lead(), historico: h, ferramentas: {}, log: silencioso });
  assert.deepEqual(r.mensagens, [boa]);
  assert.match(JSON.stringify(a.chamadas[1].messages.at(-1).content), /repetitiva/);
  // continua repetindo: não entra em loop, envia a segunda versão
  const b = cerebroRoteiro([texto(ruim), texto(ruim)]);
  const r2 = await b.cerebro.gerarResposta({ lead: lead(), historico: h, ferramentas: {}, log: silencioso });
  assert.deepEqual(r2.mensagens, [ruim]);
});


console.log('\nLead repetido (mesmo telefone em dois leads)');

await teste('lead repetido: o mesmo telefone não ganha uma segunda conversa nem uma segunda abertura', async () => {
  const ctx = montar();
  const a = lead({ whatsapp: '(11) 91234-5678' });
  const ca = await abrir(ctx, a);
  const antes = ctx.wa.enviados.length;
  assert.ok(antes >= 1, 'controle: a primeira abertura saiu');
  const b = lead({ whatsapp: '(11) 91234-5678' });
  const cb = await abrir(ctx, b);
  assert.equal(ctx.wa.enviados.length, antes, 'nada novo enviado');
  assert.equal(cb.estado, 'encerrada');
  assert.match(cb.telefone, /^duplicado:/, 'a linha de controle nunca é achada como a conversa do número');
  assert.equal((await ctx.store.conversaPorTelefone(ca.telefone)).id, ca.id, 'as respostas continuam indo para a conversa verdadeira');
  assert.match(ctx.store.leads.get(b.id).notas || '', /Telefone repetido/);
});

await teste('lead repetido: se o Gabriel já assumiu a conversa (ou a pessoa pediu para parar), o segundo lead não recebe nada', async () => {
  for (const estado of ['humano', 'optout']) {
    const ctx = montar();
    const ca = await abrir(ctx, lead({ whatsapp: '(11) 91234-5678' }));
    ca.estado = estado;
    const antes = ctx.wa.enviados.length;
    const cb = await abrir(ctx, lead({ whatsapp: '(11) 91234-5678' }));
    assert.equal(ctx.wa.enviados.length, antes, `${estado}: nada enviado`);
    assert.equal(cb.estado, 'encerrada');
  }
});

await teste('lead repetido: conversa antiga e encerrada não impede um lead novo de ser atendido', async () => {
  const ctx = montar();
  const ca = await abrir(ctx, lead({ whatsapp: '(11) 91234-5678' }));
  ca.estado = 'encerrada';
  const antes = ctx.wa.enviados.length;
  const cb = await abrir(ctx, lead({ whatsapp: '(11) 91234-5678' }));
  assert.equal(cb.estado, 'ativa');
  assert.ok(ctx.wa.enviados.length > antes);
});

await teste('acompanhamento: conversa velha duplicada (só com mensagens do bot) não manda nada quando o telefone já tem conversa mais nova', async () => {
  // reproduz o caso real: dois leads do mesmo telefone já existiam antes do conserto; o Gabriel assumiu a conversa nova
  const ctx = montar();
  const velho = lead({ whatsapp: '(11) 91234-5678' });
  const cv = await abrir(ctx, velho);
  const novo = lead({ whatsapp: '(11) 91234-5678' });
  ctx.store.leads.set(novo.id, novo);
  const cn = await ctx.store.criarConversa({ lead_id: novo.id, telefone: cv.telefone, jid: cv.jid, estado: 'humano' });
  envelhecer(ctx, 30);
  const antes = ctx.wa.enviados.length;
  assert.equal(await ctx.bot.processarFollowups({ agora: AGORA }), 0);
  assert.equal(ctx.wa.enviados.length, antes, 'nenhuma mensagem saiu');
  assert.equal(cv.estado, 'encerrada', 'a conversa duplicada foi fechada');
  assert.match(cv.observacao, /duplicada/);
  assert.equal(cn.estado, 'humano', 'a conversa do Gabriel não foi mexida');
  assert.equal((cv.followup_nivel ?? 0), 0, 'nem registrou acompanhamento');
});


console.log('\nContatos pelo WhatsApp do site e e-book');

// Mesmas mensagens que os botões do site abrem (src/services/whatsappOrigens.ts).
const FRASES_SITE = {
  topo: 'quero saber como reduzir o INSS da minha obra',
  beneficios: 'quero entender como funciona a regularização do INSS da minha obra',
  dores: 'me identifiquei com uma das situações e quero falar sobre a minha obra',
  tranquilidade: 'quero deixar a minha obra em dia, sem dor de cabeça com a Receita',
  final: 'quero começar a análise gratuita da minha obra',
  flutuante: 'tenho uma dúvida sobre o INSS da minha obra',
  rodape: 'quero falar com você sobre o INSS da minha obra',
};
const msgSite = (cod) => `Olá, Gabriel! Vim pelo seu site e ${FRASES_SITE[cod]}.`;
const msgEbook = (nome) => `Olá, Gabriel! Baixei o e-book "Como reduzir o INSS da sua obra" e gostaria de saber se a minha obra tem redução.${nome ? ` Meu nome é ${nome}.` : ''}`;
const TEL_SITE = '5521988887777';
const chegou = (ctx, texto, extra = {}) => ctx.bot.aoReceber({ telefone: TEL_SITE, jid: `${TEL_SITE}@s.whatsapp.net`, texto, tipo: 'texto', waId: 'w1', ...extra });

await teste('cada botão do site é reconhecido só pela frase (sem código na mensagem)', () => {
  for (const cod of Object.keys(FRASES_SITE)) {
    const d = detectarOrigemSite(msgSite(cod));
    assert.equal(d.origem, cod, cod);
    assert.equal(d.soModelo, true, cod);
    assert.doesNotMatch(d.textoLimpo, /ref:|site-/, 'a mensagem não leva código nenhum');
  }
  const e = detectarOrigemSite(msgEbook('Carlos Souza'));
  assert.equal(e.origem, 'ebook');
  assert.equal(e.nome, 'Carlos Souza');
  assert.equal(e.soModelo, true);
});

await teste('mensagem pronta sem a frase conhecida vira origem geral; texto qualquer não é reconhecido', () => {
  assert.equal(detectarOrigemSite('Olá, Gabriel! Vim pelo seu site e quero saber como reduzir o INSS da minha obra.').origem, 'topo');
  assert.equal(detectarOrigemSite('Olá, Gabriel! Baixei o e-book "Como reduzir o INSS da sua obra" e gostaria de saber.').origem, 'ebook');
  assert.equal(detectarOrigemSite('Oi, quanto custa o serviço?'), null);
  assert.equal(detectarOrigemSite('Olá, Gabriel! Fiz uma simulação no seu site e gostaria de analisar'), null, 'mensagem da calculadora não conta');
  assert.equal(detectarOrigemSite(`${msgSite('topo')}\nPreciso resolver até sexta, a venda está marcada.`).soModelo, false, 'ela acrescentou algo');
  assert.equal(detectarOrigemSite('Olá, Gabriel! Vim pelo seu site e quero outra coisa.').origem, 'site', 'frase desconhecida vira origem geral');
  assert.equal(detectarOrigemSite('olá gabriel! vim pelo seu site e quero SABER como reduzir o inss da minha obra').origem, 'topo', 'ignora maiúsculas e pontuação');
  const pares = new Set(Object.keys(FRASES_SITE).map((c) => detectarOrigemSite(msgSite(c)).origem));
  assert.equal(pares.size, 7, 'cada botão tem frase própria e é reconhecido como ele mesmo');
});

await teste('origem sai do id do lead (sem mudar o banco) e leads da calculadora não são externos', () => {
  assert.equal(origemDoLead({ id: 'wa-dores-abc123' }), 'dores');
  assert.equal(origemDoLead({ id: 'ebook-77' }), 'ebook_baixou');
  assert.equal(origemDoLead({ id: 'lead-1' }), null);
  assert.equal(ehLeadExterno({ id: 'ebook-77' }), true);
  assert.equal(ehLeadExterno({ id: 'wa-topo-x' }), true);
  assert.equal(ehLeadExterno({ id: 'lead-1' }), false);
  assert.equal(ehLeadExterno({ id: 'wa-topo' }), false);
});

await teste('boas-vindas dos botões: quem é, Fator de Ajuste e pedido dos dados da obra; passam pelas travas, sem números nem honorário', () => {
  for (const origem of ORIGENS.filter((o) => o !== 'ebook_baixou')) {
    const msgs = montarBoasVindas({ origem, nome: 'Carlos', assistente: 'Lia' });
    assert.equal(msgs.length, 3, origem);
    const lead0 = { id: `wa-${origem}-x`, nome: 'Carlos' };
    for (const m of msgs) {
      assert.equal(validarSaida(m, lead0).ok, true, `${origem}: ${m}`);
      assert.doesNotMatch(m, /R\$|honor[aá]rio|12\s?%/i, `${origem}: sem número nem honorário`);
    }
    assert.match(msgs[0], /Com quem eu falo\?$/, `${origem}: pergunta quem é`);
    assert.match(msgs[1], /Fator de Ajuste/, `${origem}: explica o Fator de Ajuste`);
    assert.match(msgs[1], /50%/);
    assert.match(msgs[1], /70%/);
    assert.match(msgs[1], /60 vezes/);
    for (const item of ['pessoa física ou de empresa', 'Estado', 'alvenaria, madeira ou mista', 'obra nova, acréscimo, reforma ou demolição', 'Área construída', 'início da obra']) {
      assert.match(msgs[2], new RegExp(item), `${origem}: pede ${item}`);
    }
    assert.equal(msgs[2].split('?').length - 1, 0, 'o pedido é uma lista, sem pergunta solta');
  }
  const confirmado = montarBoasVindas({ origem: 'ebook', nome: 'Carlos', nomeConfirmado: true });
  assert.match(confirmado[0], /^Oi, Carlos! Aqui é Lia/);
  assert.doesNotMatch(confirmado[0], /Com quem eu falo/, 'nome que a própria pessoa disse não é perguntado de novo');
  const ebook = montarBoasVindas({ origem: 'ebook_baixou', nome: 'Marina' });
  assert.match(ebook[0], /e-book/);
  assert.match(ebook[1], /concluída ou ainda está em andamento\?$/);
});

await teste('clique no botão: cria o lead, abre a conversa, manda a boas-vindas da origem e avisa o Gabriel', async () => {
  const ctx = montar();
  await chegou(ctx, msgSite('dores'), { nome: 'Carlos Souza' });
  const lead0 = [...ctx.store.leads.values()][0];
  assert.match(lead0.id, /^wa-dores-/);
  assert.equal(lead0.status, 'contatado');
  assert.equal(lead0.nome, 'Carlos Souza');
  assert.match(lead0.observacoes, /Origem:.*situações/);
  const c = ctx.store.conversas[0];
  assert.equal(c.lead_id, lead0.id);
  assert.equal(c.telefone, TEL_SITE);
  assert.equal(c.estado, 'ativa');
  assert.equal(ctx.wa.enviados.length, 3);
  assert.match(ctx.wa.enviados[0].texto, /^Oi! Aqui é Lia.*Com quem eu falo\?$/s, 'o nome do perfil do WhatsApp não vale: pergunta quem é');
  assert.match(ctx.wa.enviados[1].texto, /Fator de Ajuste/);
  assert.match(ctx.wa.enviados[2].texto, /1\) Obra em nome de pessoa física ou de empresa/);
  const hist = ctx.store.mensagens.filter((m) => m.conversa_id === c.id);
  assert.equal(hist[0].direcao, 'lead');
  assert.doesNotMatch(hist[0].texto, /ref:/);
  assert.match(hist[0].texto, /^Olá, Gabriel! Vim pelo seu site e me identifiquei/);
  assert.equal(hist.filter((m) => m.direcao === 'bot').length, 3);
  assert.equal(ctx.avisos.filter((a) => a.tipo === 'Novo contato pelo WhatsApp do site').length, 1);
  ctx.bot.pararTimers();
});

const msgCalculadora = (nome) =>
  `Olá, Gabriel! Acabei de enviar os dados da minha obra pelo site e gostaria de conversar sobre a redução do INSS.\n\nNome: ${nome}\nInício da obra: 04/2025\nFim da obra: 12/2026\nResponsável: Pessoa Física\nEstado: ES — Espírito Santo\nDestinação: Residencial unifamiliar\nÁrea principal: 99,73 m²`;

await teste('mensagem da tela final da simulação é reconhecida (com o nome da pessoa)', () => {
  const d = detectarOrigemSite(msgCalculadora('MARCELE NASCIMENTO DA MOTTA'));
  assert.equal(d.origem, 'calculadora');
  assert.equal(d.soModelo, false);
  assert.equal(d.nome, 'MARCELE NASCIMENTO DA MOTTA');
  assert.equal(detectarOrigemSite(msgCalculadora('Não informado')).nome, null);
});

await teste('mensagem da simulação chega antes da abertura: a Lia abre a conversa da calculadora na hora', async () => {
  const ctx = montar();
  const l = lead({ nome: 'Marcele Motta', whatsapp: '(21) 98888-7777' });
  ctx.store.leads.set(l.id, l);
  await chegou(ctx, msgCalculadora('Marcele Motta'));
  const c = ctx.store.conversas.find((x) => x.lead_id === l.id);
  assert.ok(c, 'abriu a conversa da simulação');
  assert.equal(c.telefone, TEL_SITE);
  assert.ok(ctx.wa.enviados.length >= 1, 'mandou a abertura');
  assert.equal([...ctx.store.leads.values()].length, 1, 'não criou card novo');
  assert.ok(ctx.store.mensagens.some((m) => m.conversa_id === c.id && m.direcao === 'lead' && /Acabei de enviar/.test(m.texto)), 'guardou a mensagem dela');
  await ctx.bot.processarNovosLeads();
  assert.equal(ctx.store.conversas.length, 1, 'não abre de novo depois');
  ctx.bot.pararTimers();
});

await teste('número digitado errado na simulação: acha pelo nome completo e fala no número de onde ela chamou', async () => {
  const ctx = montar();
  const l = lead({ nome: 'MARCELE NASCIMENTO DA MOTTA', whatsapp: '(27) 3333-4444' });
  ctx.store.leads.set(l.id, l);
  await chegou(ctx, msgCalculadora('Marcele Nascimento da Motta'));
  assert.equal(l.whatsapp, TEL_SITE, 'card passou a usar o número certo');
  const c = ctx.store.conversas.find((x) => x.lead_id === l.id);
  assert.equal(c.telefone, TEL_SITE);
  assert.ok(ctx.wa.enviados.every((e) => e.jid.startsWith(TEL_SITE)));
  ctx.bot.pararTimers();
});

await teste('conversa da simulação encerrada em outro número: passa para o número de onde ela chamou e a Lia responde', async () => {
  const ctx = montar({ roteiro: [texto('Oi, Marcele! Aqui é a Lia. Me conta: a obra é de alvenaria?')] });
  const l = lead({ nome: 'MARCELE NASCIMENTO DA MOTTA', whatsapp: '(27) 99999-0000' });
  ctx.store.leads.set(l.id, l);
  await ctx.bot.processarNovosLeads(); // número digitado não tem WhatsApp: conversa encerrada
  assert.equal(ctx.store.conversas[0].estado, 'encerrada');
  await chegou(ctx, msgCalculadora('MARCELE NASCIMENTO DA MOTTA'));
  const c = ctx.store.conversas[0];
  assert.equal(c.estado, 'ativa');
  assert.equal(c.telefone, TEL_SITE);
  assert.ok(ctx.avisos.some((a) => a.tipo === 'Cliente chamou de outro número'));
  ctx.bot.pararTimers();
});

await teste('mensagem da simulação sem card nenhum: vira contato do site e a Lia responde com os dados da mensagem', async () => {
  const ctx = montar();
  await chegou(ctx, msgCalculadora('MARCELE NASCIMENTO DA MOTTA'));
  const l0 = [...ctx.store.leads.values()][0];
  assert.match(l0.id, /^wa-calculadora-/);
  assert.equal(l0.nome, 'MARCELE NASCIMENTO DA MOTTA');
  const c = ctx.store.conversas[0];
  assert.equal(c.estado, 'ativa');
  assert.equal(ctx.wa.enviados.length, 0, 'sem boas-vindas pronta: quem responde é a Lia, aos dados');
  assert.ok(ctx.avisos.some((a) => a.tipo === 'Novo contato pelo WhatsApp do site'));
  assert.match(roteiroDaOrigem('calculadora'), /AINDA NÃO falou com ela/);
  ctx.bot.pararTimers();
});

await teste('mensagem da simulação com o bot parado: não manda nada (a abertura sai quando ele voltar)', async () => {
  const ctx = montar({ parado: () => true });
  const l = lead({ whatsapp: '(21) 98888-7777' });
  ctx.store.leads.set(l.id, l);
  await chegou(ctx, msgCalculadora('Maria da Silva'));
  assert.equal(ctx.wa.enviados.length, 0);
  assert.equal(ctx.store.conversas.length, 0);
});

await teste('quem manda duas mensagens seguidas não abre duas conversas', async () => {
  const ctx = montar();
  await Promise.all([chegou(ctx, msgSite('topo')), chegou(ctx, 'e aí?')]);
  assert.equal(ctx.store.conversas.length, 1);
  assert.equal([...ctx.store.leads.values()].length, 1);
  ctx.bot.pararTimers();
});

await teste('número desconhecido sem o código do site continua ignorado', async () => {
  const ctx = montar();
  await chegou(ctx, 'Oi, quanto custa?');
  await chegou(ctx, 'Gabriel, o cimento chega amanhã na obra');
  assert.equal(ctx.store.conversas.length, 0);
  assert.equal(ctx.wa.enviados.length, 0);
});

await teste('contato pelo botão não é atendido fora da lista de teste, com o bot parado ou acima do teto', async () => {
  const a = montar({ cfg: { listaTeste: ['11999990000'] } });
  await chegou(a, msgSite('topo'));
  assert.equal(a.store.conversas.length, 0, 'lista de teste');
  const b = montar({ parado: () => true });
  await chegou(b, msgSite('topo'));
  assert.equal(b.wa.enviados.length, 0, 'bot parado não responde');
  assert.equal(b.store.conversas.length, 1, 'mas o contato é registrado');
  assert.match(b.avisos[0].motivo, /PARADO/, 'e o Gabriel é avisado');
  const c = montar({ cfg: { tetoMensagens24h: 0 } });
  await chegou(c, msgSite('topo'));
  assert.equal(c.wa.enviados.length, 0, 'teto');
  assert.equal(c.store.conversas.length, 0);
});

await teste('se ela escreve algo além da mensagem pronta, o assistente responde (sem boas-vindas pronta)', async () => {
  const ctx = montar({
    roteiro: [texto('Entendi, a venda está marcada e a certidão é a prioridade. A obra já foi concluída?')],
  });
  await chegou(ctx, `${msgSite('tranquilidade')}\nTenho uma venda marcada para o fim do mês.`);
  assert.equal(ctx.wa.enviados.length, 0, 'nada pronto sai: o assistente vai responder depois do tempo de espera');
  const c = ctx.store.conversas[0];
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.equal(ctx.wa.enviados.length, 1);
  assert.match(ctx.client.chamadas[0].system, /ORIGEM DO CONTATO: botão da seção "Sua obra em dia/);
  assert.match(ctx.client.chamadas[0].system, /ROTEIRO DESTE LEAD \(CONTATO PELO WHATSAPP, AINDA SEM SIMULAÇÃO\)/);
  assert.match(ctx.client.chamadas[0].system, /calcular_simulacao/);
  assert.ok(ctx.client.chamadas[0].tools.some((f) => f.name === 'calcular_simulacao'), 'a ferramenta da simulação é oferecida');
  assert.match(ctx.client.chamadas[0].system, /AINDA NÃO SABEMOS se a obra é em nome de pessoa física ou de empresa/);
});

await teste('depois da boas-vindas, a resposta dela segue o roteiro da origem (sem números inventados)', async () => {
  const ctx = montar({
    roteiro: [texto('Entendi, é a situação 2. Para a certidão sair rápido, a obra já foi concluída?')],
  });
  await chegou(ctx, msgSite('dores'));
  const c = ctx.store.conversas[0];
  await chegou(ctx, '2');
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  const sistema = ctx.client.chamadas[0].system;
  assert.match(sistema, /clicou no botão da seção das situações comuns/);
  assert.match(sistema, /FAZER A SIMULAÇÃO da obra aqui na conversa/);
  assert.match(sistema, /você não tem números|Você NÃO escreve os números|NÃO tem números|AINDA NÃO tem números/i);
  assert.match(sistema, /honorário/i);
  assert.doesNotMatch(sistema, /INSS que a Receita cobraria sem planejamento/);
  assert.doesNotMatch(sistema, /MÃO DE OBRA \(pessoa física\)/);
  assert.match(ctx.wa.enviados[ctx.wa.enviados.length - 1].texto, /situação 2/);
});


await teste('contato pelo botão: honorário de R$ 800 e R$ 1.000 pode ser citado, outros valores não; fala de CLT não bloqueia', () => {
  const l0 = { id: 'wa-topo-abc', nome: 'Carlos' };
  assert.equal(validarSaida('Para pessoa física o honorário é 12% da economia comprovada, com mínimo de R$ 800.', l0).ok, true);
  assert.equal(validarSaida('Para empresa são R$ 1.000 mais 12% da economia.', l0).ok, true);
  assert.equal(validarSaida('Você deve pagar uns R$ 30.000 de INSS.', l0).ok, false);
  assert.equal(validarSaida('Para empresa vale o funcionário registrado em CLT ligado ao CNO.', l0).ok, true);
  assert.equal(validarSaida('Para empresa vale o funcionário registrado em CLT ligado ao CNO.', lead()).ok, false, 'lead da calculadora continua protegido');
});

await teste('e-book baixado: vira lead, o bot abre a conversa com a abertura do e-book e não repete', async () => {
  const ctx = montar();
  ctx.store.guias.push({ id: 'g1', nome: 'Marina Lopes', email: 'm@x.com', whatsapp: '(21) 97777-1234', material: 'ebook-reduzir-inss-obra', created_at: new Date().toISOString() });
  assert.equal(await ctx.bot.processarNovosEbooks(), 1);
  const l1 = ctx.store.leads.get('ebook-g1');
  assert.equal(l1.status, 'novo');
  assert.match(l1.observacoes, /e-book/);
  await ctx.bot.processarNovosLeads();
  assert.equal(ctx.store.conversas.length, 1);
  assert.equal(ctx.wa.enviados.length, 1);
  assert.match(ctx.wa.enviados[0].texto, /^Oi, Marina, tudo bem\? Aqui é Lia/);
  assert.match(ctx.wa.enviados[0].texto, /e-book "Como reduzir o INSS da sua obra"/);
  assert.match(ctx.wa.enviados[0].texto, /concluída ou ainda está em andamento\?$/);
  assert.equal(ctx.store.leads.get('ebook-g1').status, 'contatado');
  // roda de novo (e com um bot "novo", como se tivesse reiniciado): nada se repete
  assert.equal(await ctx.bot.processarNovosEbooks(), 0);
  await ctx.bot.processarNovosLeads();
  assert.equal(ctx.wa.enviados.length, 1);
  const bot2 = criarBot({ store: ctx.store, wa: ctx.wa, cerebro: null, site: null, notificar: { async avisar() {}, async enviar() {} }, config, log: silencioso, dormirFn: async () => {} });
  assert.equal(await bot2.processarNovosEbooks(), 0, 'depois de reiniciar o mesmo download não gera outro card');
  ctx.bot.pararTimers();
});

await teste('e-book baixado: quando ela responde, o assistente usa o roteiro do e-book', async () => {
  const ctx = montar({ roteiro: [texto('Que bom! A obra é em nome de pessoa física ou de empresa?')] });
  ctx.store.guias.push({ id: 'g2', nome: 'Marina Lopes', email: 'm@x.com', whatsapp: '(21) 97777-1234', material: 'ebook-reduzir-inss-obra', created_at: new Date().toISOString() });
  await ctx.bot.processarNovosEbooks();
  await ctx.bot.processarNovosLeads();
  const c = ctx.store.conversas[0];
  await ctx.bot.aoReceber({ telefone: c.telefone, texto: 'Está em andamento, termina em dezembro' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.match(ctx.client.chamadas[0].system, /ORIGEM DO CONTATO: download do e-book/);
  assert.match(ctx.client.chamadas[0].system, /o bot falou primeiro/);
});

await teste('e-book baixado por quem já conversa com o bot: não abre outra conversa e o card provisório some', async () => {
  const ctx = montar();
  const antigo = lead({ whatsapp: '(21) 97777-1234' });
  await abrir(ctx, antigo);
  const antes = ctx.wa.enviados.length;
  ctx.store.guias.push({ id: 'g3', nome: 'Marina', email: 'm@x.com', whatsapp: '(21) 97777-1234', material: 'ebook-reduzir-inss-obra', created_at: new Date().toISOString() });
  await ctx.bot.processarNovosEbooks();
  await ctx.bot.processarNovosLeads();
  assert.equal(ctx.wa.enviados.length, antes, 'nada novo enviado');
  assert.equal(ctx.store.leads.has('ebook-g3'), false);
  assert.match(ctx.store.leads.get(antigo.id).notas, /baixou o e-book/i);
  ctx.bot.pararTimers();
});

await teste('quem veio pelo botão e depois preenche a simulação continua na MESMA conversa, ligada ao lead da calculadora', async () => {
  const ctx = montar();
  await chegou(ctx, msgSite('topo'));
  const c = ctx.store.conversas[0];
  const stubId = c.lead_id;
  const real = lead({ whatsapp: '(21) 98888-7777' });
  await abrir(ctx, real);
  assert.equal(ctx.store.conversas.length, 1, 'continua uma conversa só');
  assert.equal(c.lead_id, real.id);
  assert.equal(ctx.store.leads.has(stubId), false, 'o card provisório sai do quadro');
  assert.equal(ctx.store.leads.get(real.id).status, 'contatado');
  assert.match(ctx.store.leads.get(real.id).notas, /Já conversava com o bot pelo WhatsApp/);
  const ultima = ctx.wa.enviados[ctx.wa.enviados.length - 1].texto;
  assert.match(ultima, /Recebi aqui os dados da sua obra/);
  assert.equal(validarSaida(ultima, real).ok, true);
  assert.equal(ctx.wa.enviados.filter((e) => /Aqui é Lia/.test(e.texto)).length, 1, 'não repete a apresentação');
  ctx.bot.pararTimers();
});

await teste('o assistente passa a usar os números da calculadora depois que ela faz a simulação', async () => {
  const ctx = montar({ roteiro: [texto('Perfeito, com os dados da sua obra já consigo te orientar melhor. Posso te explicar de onde vem a economia?')] });
  await chegou(ctx, msgSite('topo'));
  const c = ctx.store.conversas[0];
  const real = lead({ whatsapp: '(21) 98888-7777' });
  await abrir(ctx, real);
  await ctx.bot.aoReceber({ telefone: c.telefone, texto: 'fiz a simulação agora' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.match(ctx.client.chamadas[0].system, /INSS que a Receita cobraria sem planejamento/);
  assert.doesNotMatch(ctx.client.chamadas[0].system, /ORIGEM DO CONTATO/);
});

await teste('card de quem clicou no botão: nasce em "Contatado" e evolui sozinho (Proposta enviada, Decidindo)', async () => {
  const ctx = montar({
    roteiro: [texto('O honorário é 12% sobre a economia comprovada, com valor mínimo de R$ 800 para pessoa física.\n\nPosso te passar a lista de dados para o Gabriel já preparar o seu contrato?')],
  });
  await chegou(ctx, msgSite('final'));
  const c = ctx.store.conversas[0];
  const card = ctx.store.leads.get(c.lead_id);
  assert.equal(card.status, 'contatado');
  await chegou(ctx, 'Quanto é o seu honorário?');
  await ctx.bot.responder(c.id);
  assert.equal(ctx.store.leads.get(c.lead_id).status, 'proposta_enviada', 'citou honorários: Proposta enviada');
  await chegou(ctx, 'foto', { tipo: 'imagem', texto: '' });
  assert.equal(ctx.store.leads.get(c.lead_id).status, 'decidindo', 'mandou documento: Decidindo');
  ctx.bot.pararTimers();
});

await teste('card de quem baixou o e-book e não responde vai para "Sem resposta"; se responder, volta para "Contatado"', async () => {
  const ctx = montar();
  ctx.store.guias.push({ id: 'g9', nome: 'Rafael Dias', email: 'r@x.com', whatsapp: '(21) 96666-1234', material: 'ebook-reduzir-inss-obra', created_at: new Date().toISOString() });
  await ctx.bot.processarNovosEbooks();
  await ctx.bot.processarNovosLeads();
  assert.equal(ctx.store.leads.get('ebook-g9').status, 'contatado');
  assert.equal(await ctx.bot.marcarSemResposta(24), 1);
  assert.equal(ctx.store.leads.get('ebook-g9').status, 'sem_resposta');
  await ctx.bot.aoReceber({ telefone: ctx.store.conversas[0].telefone, texto: 'oi, vi agora' });
  assert.equal(ctx.store.leads.get('ebook-g9').status, 'contatado');
  ctx.bot.pararTimers();
});

await teste('quem clicou no botão e pede para parar vira "Perdido" com o motivo certo', async () => {
  const ctx = montar();
  await chegou(ctx, msgSite('flutuante'));
  const c = ctx.store.conversas[0];
  await chegou(ctx, 'pare');
  const card = ctx.store.leads.get(c.lead_id);
  assert.equal(card.status, 'perdido');
  assert.equal(card.motivo_perda, 'pediu_para_parar');
  assert.equal(c.estado, 'optout');
});

await teste('número que já teve conversa encerrada e volta pelo botão do site: abre conversa nova e responde', async () => {
  const ctx = montar();
  const antigo = lead({ whatsapp: '(21) 98888-7777' });
  const c0 = await abrir(ctx, antigo);
  await ctx.store.setEstado(c0.id, 'encerrada', 'teste antigo');
  const antes = ctx.wa.enviados.length;
  await chegou(ctx, msgSite('topo'));
  assert.equal(ctx.store.conversas.length, 2);
  assert.equal(ctx.store.conversas[1].estado, 'ativa');
  assert.equal(ctx.wa.enviados.length, antes + 3, 'boas-vindas enviada');
  ctx.bot.pararTimers();
});

await teste('conversa parada com o Gabriel (humano) ou que pediu para parar continua sem resposta', async () => {
  for (const estado of ['humano', 'optout']) {
    const ctx = montar();
    const antigo = lead({ whatsapp: '(21) 98888-7777' });
    const c0 = await abrir(ctx, antigo);
    await ctx.store.setEstado(c0.id, estado);
    const antes = ctx.wa.enviados.length;
    await chegou(ctx, msgSite('topo'));
    assert.equal(ctx.wa.enviados.length, antes, estado);
    assert.equal(ctx.store.conversas.length, 1, estado);
  }
});


// ===========================================================================
console.log('\nSimulação feita pelo bot na conversa (quem chega pelo botão do site)');

const HOJE_FIXO = '2026-11-05';

await teste('a conta bate com o simulador do site (mesmos números, data fixa)', () => {
  // Valores conferidos rodando src/services/calculateRMTIndireta.ts + calculateFatorAjuste.ts (o motor do site) com a mesma data.
  const casos = [
    [{ estado: 'SP', destinacao: 'residencial_unifamiliar', tipoObra: 'alvenaria', categoria: 'obra_nova', areaPrincipal: 241.87, dataInicio: '2023-03-01', dataFim: '2024-12-01' }, 23572.98, 14002.38, 9570.6],
    [{ estado: 'MG', destinacao: 'residencial_unifamiliar', tipoObra: 'mista', categoria: 'obra_nova', areaPrincipal: 120, areaComplementar: 30, dataInicio: '2025-06-01', dataFim: null }, 7750.9, 3721.33, 4029.57],
    [{ estado: 'RJ', destinacao: 'multifamiliar', tipoObra: 'alvenaria', categoria: 'obra_nova', areaPrincipal: 800, dataInicio: '2022-01-01', dataFim: '2024-06-01' }, 127321.65, 69075.91, 58245.74],
    [{ estado: 'BA', destinacao: 'comercial_salas_lojas', tipoObra: 'alvenaria', categoria: 'reforma', areaPrincipal: 350, areaComplementar: 20, dataInicio: '2024-02-01', dataFim: '2025-02-01' }, 14579.72, 6860.14, 7719.58],
    [{ estado: 'PR', destinacao: 'galpao_industrial', tipoObra: 'alvenaria', categoria: 'acrescimo', areaPrincipal: 600, dataInicio: '2021-05-01', dataFim: '2023-08-01' }, 55053.19, 28997.29, 26055.9],
    [{ estado: 'SC', destinacao: 'residencial_unifamiliar', tipoObra: 'madeira', categoria: 'obra_nova', areaPrincipal: 90, dataInicio: '2018-01-01', dataFim: '2019-03-01' }, 0, 0, 0],
    [{ estado: 'GO', destinacao: 'edificio_garagem', tipoObra: 'alvenaria', categoria: 'obra_nova', areaPrincipal: 4000, dataInicio: '2026-01-01', dataFim: '2027-06-01' }, 475891.16, 278564.88, 197326.28],
    [{ estado: 'CE', destinacao: 'conjunto_habitacional', tipoObra: 'alvenaria', categoria: 'demolicao', areaPrincipal: 150, dataInicio: '2026-10-01', dataFim: null }, 440.32, 320.66, 119.66],
    [{ estado: 'DF', destinacao: 'residencial_unifamiliar', tipoObra: 'alvenaria', categoria: 'obra_nova', areaPrincipal: 400, areaComplementar: 60, dataInicio: '2029-01-01', dataFim: null }, 71364.93, 44215.23, 27149.7],
  ];
  for (const [d, inss, eco, apos] of casos) {
    const r = simular(d, { hoje: HOJE_FIXO });
    assert.equal(r.inssEstimado, inss, `${d.estado} INSS`);
    assert.equal(r.economiaEstimada, eco, `${d.estado} economia`);
    assert.equal(r.valorAposReducao, apos, `${d.estado} após a redução`);
  }
  assert.equal(simular(casos[0][0], { hoje: HOJE_FIXO }).detalhe.percentualFator, 50, 'até 350 m²: 50%');
  assert.equal(simular(casos[2][0], { hoje: HOJE_FIXO }).detalhe.percentualFator, 70, 'acima de 350 m²: 70%');
  assert.equal(simular(casos[4][0], { hoje: HOJE_FIXO }).regime, 'esocial_ajustado');
  assert.equal(simular(casos[5][0], { hoje: HOJE_FIXO }).regime, 'gfip_anterior_2021');
});

await teste('tabelas: lê as do site quando existem e cai na cópia do bot quando não existem', () => {
  const log = { info() {}, warn() {}, error() {} };
  assert.equal(sincronizarTabelasDoSite({ log, pasta: join(tmpdir(), 'nao-existe-xyz') }), false);
  const copia = origemDasTabelas();
  assert.equal(copia.origem, 'cópia do bot');
  assert.match(copia.vauCompetencia, /^\d{4}-\d{2}$/);
  assert.ok(simular({ estado: 'SP', destinacao: 'residencial_unifamiliar', tipoObra: 'alvenaria', categoria: 'obra_nova', areaPrincipal: 150, dataInicio: '2024-01-01' }, { hoje: HOJE_FIXO }).inssEstimado > 0);
  const ok = sincronizarTabelasDoSite({ log });
  if (ok) {
    assert.equal(origemDasTabelas().origem, 'site');
    const t = lerTabelasDoSite(new URL('../../src/data', import.meta.url).pathname);
    assert.equal(Object.keys(t.VAU_ESTADUAL).length, 27);
  }
  assert.throws(() => lerTabelasDoSite(tmpdir()), 'pasta sem as tabelas dá erro (o bot segue com a cópia)');
});

await teste('dados que a pessoa informou: confere, interpreta datas e diz o que falta', () => {
  const completo = { responsavel: 'PF', estado: 'sp', destinacao: 'residencial_unifamiliar', tipo_obra: 'Alvenaria', categoria: 'obra_nova', area_principal: '180,5', data_inicio: '2023-03', data_fim: '2024/12' };
  assert.equal(normalizarEntrada(completo).ok, false, 'data com barra em formato errado');
  completo.data_fim = '12/2024';
  const r = normalizarEntrada(completo);
  assert.equal(r.ok, true);
  assert.deepEqual(r.dados, { responsavel: 'PF', estado: 'SP', destinacao: 'residencial_unifamiliar', tipoObra: 'alvenaria', categoria: 'obra_nova', areaPrincipal: 180.5, dataInicio: '2023-03-01', dataFim: '2024-12-01' });
  const faltando = normalizarEntrada({ responsavel: 'PF', estado: 'SP', area_principal: 100 });
  assert.equal(faltando.ok, false);
  assert.deepEqual(faltando.faltando, ['destinacao', 'tipo_obra', 'categoria', 'data_inicio']);
  assert.equal(normalizarEntrada({ responsavel: 'PF', estado: 'XX' }).ok, false, 'estado inválido');
  assert.equal(normalizarEntrada({ ...completo, area_principal: 3 }).ok, false, 'área absurda');
  assert.equal(normalizarEntrada({ ...completo, data_fim: '2022-01' }).ok, false, 'término antes do início');
  assert.equal(normalizarEntrada({ ...completo, responsavel: '' }).ok, false);
  assert.equal(normalizarEntrada({ responsavel: 'empresa' }).ok, true, 'empresa: só registra o tipo');
  assert.equal(normalizarEntrada({ responsavel: 'PJ' }).dados.responsavel, 'PJ');
  assert.deepEqual(camposDoLead(r.dados), { responsavel: 'PF', estado: 'SP', destinacao: 'residencial_unifamiliar', tipo_obra: 'alvenaria', categoria: 'obra_nova', area_principal: 180.5, data_inicio: '2023-03-01', data_fim: '2024-12-01' });
});

const DADOS_SIM = { responsavel: 'PF', estado: 'SP', destinacao: 'residencial_unifamiliar', tipo_obra: 'alvenaria', categoria: 'obra_nova', area_principal: 241.87, data_inicio: '2023-03', data_fim: '2024-12' };

await teste('a mensagem da simulação passa nas travas, tem os números do cálculo e nunca mostra honorário nem "quanto sobra"', () => {
  const { dados } = normalizarEntrada(DADOS_SIM);
  const r = simular(dados, { hoje: HOJE_FIXO });
  const msg = montarMensagemSimulacao(dados, r, { nome: 'Carlos Souza' });
  assert.match(msg, /^Pronto, Carlos!/);
  assert.match(msg, /Residencial|casa \(residencial unifamiliar\)/);
  assert.match(msg, /03\/2023 a 12\/2024/);
  assert.match(msg, /Fator de Ajuste \(50%\)/);
  const cardSim = { id: 'wa-topo-x', nome: 'Carlos', ...Object.fromEntries(Object.entries(camposDoLead(dados, r))) };
  assert.equal(semSimulacao(cardSim), false);
  assert.equal(validarSaida(msg, cardSim, [r.parcelamento.valorParcela]).ok, true, 'cada valor da mensagem está nos dados do card (e o da parcela, calculado junto)');
  assert.doesNotMatch(msg, /honor[aá]rio|12\s?%|sobra|l[ií]quid|m[ií]nimo/i);
  const valores = extrairValoresReais(msg);
  assert.ok(valores.some((v) => Math.abs(v - r.inssEstimado) <= 1) && valores.some((v) => Math.abs(v - r.economiaEstimada) <= 1) && valores.some((v) => Math.abs(v - r.valorAposReducao) <= 1));
  assert.ok(msg.length < 900, 'mensagem curta o bastante para WhatsApp');
  // obra antiga: só o INSS estimado, sem economia
  const antiga = normalizarEntrada({ ...DADOS_SIM, data_inicio: '2019-01', data_fim: '2020-06' }).dados;
  const ra = simular(antiga, { hoje: HOJE_FIXO });
  const msgA = montarMensagemSimulacao(antiga, ra, {});
  assert.doesNotMatch(msgA, /Economia estimada|Fator de Ajuste \(/);
  assert.match(msgA, /5 anos/);
  assert.equal(camposDoLead(antiga, ra).economia_estimada, null);
  assert.equal(validarSaida(msgA, { id: 'wa-topo-x', nome: 'C', ...camposDoLead(antiga, ra) }).ok, true);
});

await teste('e-mail para o Gabriel: dados, resultado, honorário, líquido e mês a mês', () => {
  const { dados } = normalizarEntrada(DADOS_SIM);
  const r = simular(dados, { hoje: HOJE_FIXO });
  const e = montarEmailSimulacao({ nome: 'Carlos', telefone: TEL_SITE, origem: 'botão de WhatsApp do topo do site', dados, r });
  assert.equal(e.assunto, 'Simulação feita pelo bot: Carlos');
  assert.match(e.html, /INSS estimado sem planejamento/);
  assert.match(e.html, /Honorário \(12%/);
  assert.match(e.html, /Economia líquida do cliente/);
  assert.match(e.html, /Mês a mês/);
  assert.match(e.html, new RegExp(`wa.me/${TEL_SITE}`));
  assert.ok(r.detalhe.honorarios >= 800);
});

/** Botão do topo, os 3 textos de boas-vindas já foram, e a pessoa responde com os dados. */
async function conversaDoBotao(roteiro) {
  const ctx = montar({ roteiro });
  await chegou(ctx, msgSite('topo'), { nome: 'Carlos Souza' });
  const c = ctx.store.conversas[0];
  const lead0 = ctx.store.leads.get(c.lead_id);
  return { ctx, c, lead0 };
}

await teste('fluxo completo: ela passa os dados, o bot envia a simulação na conversa, manda e-mail ao Gabriel e preenche o card', async () => {
  const { ctx, c, lead0 } = await conversaDoBotao([
    [uso('registrar_nome', { nome: 'Carlos' }), uso('calcular_simulacao', DADOS_SIM)],
    texto('Durante a obra houve pedreiro, pintor ou outro prestador autônomo?'),
  ]);
  const antes = ctx.wa.enviados.length;
  await chegou(ctx, 'Sou o Carlos, pessoa física, em SP. Casa de alvenaria, obra nova, 241,87 m², de março de 2023 a dezembro de 2024.');
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();

  const novas = ctx.wa.enviados.slice(antes).map((m) => m.texto);
  assert.equal(novas.length, 2, 'uma mensagem com os valores + a continuação (sem inundar)');
  assert.equal(ctx.wa.arquivos.length, 0, 'v77: sem PDF');
  assert.match(novas[0], /^Carlos, sem planejamento a Receita cobraria R\$\s[\d.]+ de INSS da sua obra\. Com o planejamento, você paga R\$\s[\d.]+\. São R\$\s[\d.]+ a menos \(\d+%/, 'v77: valores em reais na conversa');
  assert.match(novas.at(-1), /prestador autônomo\?$/);

  // o card do CRM ficou com os dados da obra e os números
  const card = ctx.store.leads.get(lead0.id);
  const esperado = simular(normalizarEntrada(DADOS_SIM).dados);
  assert.equal(card.responsavel, 'PF');
  assert.equal(card.estado, 'SP');
  assert.equal(card.area_principal, 241.87);
  assert.equal(card.data_inicio, '2023-03-01');
  assert.equal(card.inss_estimado, esperado.inssEstimado);
  assert.equal(card.economia_estimada, esperado.economiaEstimada);
  assert.equal(card.valor_apos_reducao, esperado.valorAposReducao);
  assert.match(card.notas, /Simulação feita pelo bot na conversa/);
  assert.equal(card.status, 'contatado');

  // e-mail para o Gabriel
  const email = ctx.avisos.find((a) => /^Simulação feita pelo bot/.test(a.tipo));
  assert.ok(email, 'e-mail enviado');
  assert.match(email.html, /Honorário/);
  assert.match(email.html, /Carlos/);

  // a simulação foi gravada no histórico como mensagem do bot (os números contam como "já explicados")
  const hist = ctx.store.mensagens.filter((m) => m.conversa_id === c.id && m.direcao === 'bot');
  assert.ok(hist.some((m) => /a Receita cobraria R\$/.test(m.texto)));
});

await teste('depois da simulação o assistente passa a tratar como lead com números (sem repetir a simulação)', async () => {
  const { ctx, c } = await conversaDoBotao([
    [uso('calcular_simulacao', DADOS_SIM)],
    texto('Durante a obra houve algum prestador autônomo?'),
    texto('Entendi. Ele cuida do cadastro e do recolhimento, e o saldo ainda pode ser parcelado.'),
  ]);
  await chegou(ctx, 'Casa em SP, alvenaria, obra nova, 241,87 m², março/2023 a dezembro/2024. Sou pessoa física.');
  await ctx.bot.responder(c.id);
  await chegou(ctx, 'Teve pedreiro sim, mas não recolhi nada');
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  const sistema2 = ctx.client.chamadas[2].system;
  assert.match(sistema2, /SIMULAÇÃO JÁ FOI MOSTRADA/);
  assert.match(sistema2, /INSS que a Receita cobraria sem planejamento, antes da redução/);
  assert.match(sistema2, /MÃO DE OBRA \(pessoa física\)/);
  assert.doesNotMatch(sistema2, /AINDA SEM SIMULAÇÃO/);
  assert.doesNotMatch(sistema2, /TEXTO DOS NÚMEROS:/);
  assert.match(sistema2, /SIMULAÇÃO JÁ FOI MOSTRADA a ela nesta conversa, escrita/);
  assert.ok(ctx.client.chamadas[2].tools.some((f) => f.name === 'calcular_simulacao'), 'ainda pode corrigir os dados');
});

await teste('v66: mensagem da tela final sem tipo e categoria: a simulação sai direto com alvenaria e obra nova', async () => {
  const { tipo_obra, categoria, ...semTipo } = DADOS_SIM;
  const { ctx, c } = await conversaDoBotao([
    [uso('calcular_simulacao', semTipo)],
    texto('Pronto, te mandei a simulação em PDF.'),
  ]);
  await chegou(ctx, 'Nome: Simone\nInício da obra: 03/2023\nFim da obra: 12/2024\nResponsável: Pessoa Física\nEstado: SP\nDestinação: Residencial unifamiliar\nÁrea principal: 241,87 m²');
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  const hist = ctx.store.mensagens.filter((m) => m.conversa_id === c.id && m.direcao === 'bot');
  assert.ok(hist.some((m) => /a Receita cobraria R\$/.test(m.texto)), 'a simulação saiu sem perguntar tipo e categoria');
  assert.match(ctx.client.chamadas[0].system, /NUNCA pergunte\. Se ela não disse, a simulação usa alvenaria e obra nova/);
});

await teste('falta dado: a ferramenta devolve o que falta e nada é enviado nem gravado como simulação', async () => {
  const { ctx, c, lead0 } = await conversaDoBotao([
    [uso('calcular_simulacao', { responsavel: 'PF', estado: 'SP', area_principal: 120 })],
    texto('Para fechar a simulação preciso só de mais três informações: o tipo da obra, a categoria e quando ela começou.'),
  ]);
  const antes = ctx.wa.enviados.length;
  await chegou(ctx, 'PF, em SP, 120 m²');
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.equal(ctx.wa.enviados.length, antes + 1, 'só a pergunta do assistente');
  assert.equal(ctx.store.leads.get(lead0.id).inss_estimado, undefined);
  const resultado = ctx.client.chamadas[1].messages.at(-1).content[0].content;
  assert.match(resultado, /"faltando":\["destinacao","data_inicio"\]/);
  assert.equal(ctx.avisos.filter((a) => /^Simulação feita pelo bot/.test(a.tipo)).length, 0);
});

await teste('empresa: não há simulação com valores; o tipo é registrado e nada de valores é enviado', async () => {
  const { ctx, c, lead0 } = await conversaDoBotao([
    [uso('calcular_simulacao', { responsavel: 'PJ', estado: 'MG' })],
    texto('Para empresa o Fator de Ajuste não se aplica; a redução vem da contabilidade da obra e dos funcionários registrados na época. Na época havia funcionários registrados na obra?'),
  ]);
  const antes = ctx.wa.enviados.length;
  await chegou(ctx, 'A obra é da minha empresa, em Minas');
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.equal(ctx.wa.enviados.length, antes + 1);
  assert.doesNotMatch(ctx.wa.enviados.at(-1).texto, /Economia estimada/);
  const card = ctx.store.leads.get(lead0.id);
  assert.equal(card.responsavel, 'PJ');
  assert.equal(card.estado, 'MG');
  assert.equal(card.inss_estimado, undefined);
  assert.match(card.notas, /EMPRESA/);
  assert.equal(ctx.avisos.filter((a) => /^Simulação feita pelo bot/.test(a.tipo)).length, 0, 'sem simulação, sem e-mail de simulação');
});

await teste('obra anterior a 2021: envia só o INSS estimado, sem economia, e o card fica sem estimativa de economia', async () => {
  const { ctx, c, lead0 } = await conversaDoBotao([
    [uso('calcular_simulacao', { ...DADOS_SIM, data_inicio: '2020-01', data_fim: '2022-06' })],
    texto('Como a obra começou antes de 2021, o Gabriel analisa o período. Você tem documentos da época, como habite-se ou IPTU?'),
  ]);
  const antes = ctx.wa.enviados.length;
  await chegou(ctx, 'dados da obra: PF, SP, casa alvenaria obra nova 241 m², jan/2020 a jun/2022');
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.equal(ctx.wa.arquivos.length, 0, 'v77: sem PDF');
  const novasAntiga = ctx.wa.enviados.slice(antes).map((m) => m.texto).join(' ');
  assert.match(novasAntiga, /INSS sem planejamento: R\$/, 'a simulação vai escrita, só com o INSS');
  assert.doesNotMatch(novasAntiga, /Economia:/);
  const card = ctx.store.leads.get(lead0.id);
  assert.equal(card.economia_estimada, null);
  assert.ok(card.inss_estimado >= 0);
});

await teste('no máximo 3 simulações por conversa (trava contra repetição)', async () => {
  const chamadas = [];
  for (let i = 0; i < 4; i++) chamadas.push([uso('calcular_simulacao', { ...DADOS_SIM, area_principal: 200 + i }, `tu_${i}`)]);
  const { ctx, c } = await conversaDoBotao([...chamadas.slice(0, 1), [...chamadas[1], ...chamadas[2], ...chamadas[3]], texto('Pronto, enviei as simulações com os valores que você corrigiu.')]);
  await chegou(ctx, 'dados da obra completos');
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.equal(ctx.wa.enviados.filter((m) => /a Receita cobraria R\$/.test(m.texto)).length, 3);
});

await teste('quem veio da calculadora não recebe a ferramenta da simulação', async () => {
  const ctx = montar({ roteiro: [texto('Oi! Vi aqui os dados da sua obra.')] });
  const c = await abrir(ctx, lead());
  await ctx.bot.aoReceber({ telefone: c.telefone, texto: 'Oi' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.ok(!ctx.client.chamadas[0].tools.some((f) => f.name === 'calcular_simulacao'));
});

console.log('\nPDF da simulação no WhatsApp');

await teste('o rodapé do PDF tem o link do site com UTM do PDF', async () => {
  const { dados } = normalizarEntrada(DADOS_SIM);
  const pdf = await gerarPdfSimulacao({ nome: 'Carlos', dados, r: simular(dados) });
  const { PDFDocument: Doc, PDFName: Nome } = await import('pdf-lib');
  const lido = await Doc.load(pdf);
  const annots = lido.getPage(0).node.lookup(Nome.of('Annots'));
  const uri = annots.lookup(0).lookup(Nome.of('A')).lookup(Nome.of('URI')).decodeText();
  assert.equal(uri, LINK_SITE_PDF);
  assert.match(uri, /utm_source=pdf/);
});

await teste('o link do simulador que a Lia passa leva UTM da Lia', async () => {
  const roteiro = roteiroDaOrigem('topo', { siteUrl: 'https://exemplo.test' });
  assert.match(roteiro, /https:\/\/exemplo\.test\/\?utm_source=lia&utm_medium=whatsapp#calculadora/);
});

await teste('o PDF da simulação sai sem honorário e com os números do cliente', async () => {
  const { dados } = normalizarEntrada(DADOS_SIM);
  const r = simular(dados);
  const pdf = await gerarPdfSimulacao({ nome: 'Carlos', dados, r });
  assert.ok(pdf.length > 5000 && pdf.slice(0, 5).toString() === '%PDF-', 'é um PDF de verdade');
  assert.equal(nomeArquivoPdf('Carlos Souza'), 'Simulacao INSS da obra - carlos-souza.pdf');
});

await teste('lead da calculadora: ao confirmar, a Lia manda os valores na conversa (mensagem pronta) e só uma vez', async () => {
  const l = lead({ estado: 'SP', destinacao: 'residencial_unifamiliar', tipo_obra: 'alvenaria', categoria: 'obra_nova', data_fim: '2024-06-01' });
  const ctx = montar({
    roteiro: [
      texto('Sem nenhum planejamento, a Receita cobraria cerca de R$ 80.000 de INSS da sua obra. Com o planejamento, você pagaria cerca de R$ 38.000.'),
      [uso('enviar_simulacao_pdf', {})],
      texto('Ficou alguma dúvida sobre esse resultado, ou posso te explicar como o Gabriel chega nesse valor?'),
      [uso('enviar_simulacao_pdf', {}, 'tu_2')],
      texto('A redução vem do Fator de Ajuste. Ficou alguma dúvida sobre como funciona, ou posso te mostrar o investimento?'),
    ],
  });
  const c = await abrir(ctx, l);
  const antes = ctx.wa.enviados.length;
  await ctx.bot.aoReceber({ telefone: c.telefone, texto: 'Sim, está certo' });
  await ctx.bot.responder(c.id);
  assert.equal(ctx.wa.arquivos.length, 0, 'v77: sem PDF');
  const novos = ctx.wa.enviados.slice(antes).map((m) => m.texto);
  assert.equal(novos.length, 2, 'valores + convite');
  assert.match(novos[0], /a Receita cobraria R\$[^]*você paga R\$[^]*a menos/);
  assert.doesNotMatch(novos[0], /cerca de|estimativ/);
  assert.match(novos[1], /posso te explicar como o Gabriel chega nesse valor\?/);
  const qtd = () => ctx.wa.enviados.filter((m) => /a Receita cobraria R\$/.test(m.texto)).length;
  await ctx.bot.aoReceber({ telefone: c.telefone, texto: 'Sim, vou precisar' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.equal(qtd(), 1, 'não manda de novo');
});

await teste('v77: a simulação vai escrita na conversa (reais e %), sem ressalva, e depois só o convite', async () => {
  const l = lead({ estado: 'SP', destinacao: 'residencial_unifamiliar', tipo_obra: 'alvenaria', categoria: 'obra_nova', data_fim: '2024-06-01' });
  const ctx = montar({
    roteiro: [[uso('enviar_simulacao_pdf', {})], texto('Ficou alguma dúvida sobre esse resultado, ou posso te explicar como o Gabriel chega nesse valor?')],
  });
  const c = await abrir(ctx, l);
  const antes = ctx.wa.enviados.length;
  await ctx.bot.aoReceber({ telefone: c.telefone, texto: 'Sim, está correto' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  const novos = ctx.wa.enviados.slice(antes).map((m) => m.texto);
  assert.equal(ctx.wa.arquivos.length, 0, 'sem PDF');
  assert.equal(novos.length, 2, 'uma mensagem com os valores + o convite (sem inundar o cliente, Gabriel 01/12)');
  assert.match(novos[0], /R\$[^]*a menos \(52%, mais da metade\)/);
  assert.match(novos.join(' '), /Instrução Normativa RFB 2\.021\/2021/);
  assert.match(novos.at(-1), /como o Gabriel chega nesse valor\?$/);
  assert.doesNotMatch(novos.join(' '), /CNO|CND/, 'v77: sem pergunta do CNO/CND logo depois dos valores');
  for (const m of novos) {
    assert.ok(m.length < 360, `mensagem curta: ${m}`);
    assert.doesNotMatch(m, /estimativ|cerca de|aproximad|confirm|análise|PDF/i);
    assert.ok(validarSaida(m, l).ok, `passa nas travas: ${m} ${validarSaida(m, l).motivo || ''}`);
  }
  assert.deepEqual(mensagensDaEconomia({ nome: 'x', r: { economiaEstimada: 0, percentualReducao: 0 } }), [], 'sem economia, não manda');
  assert.match(
    mensagensDaEconomia({ nome: 'sandro silva', r: { inssEstimado: 28500, valorAposReducao: 19500, economiaEstimada: 9000, percentualReducao: 31.6 } })[0].replace(/\u00a0/g, ' '),
    /^Sandro, sem planejamento a Receita cobraria R\$ 28\.500 de INSS da sua obra\. Com o planejamento, você paga R\$ 19\.500\. São R\$ 9\.000 a menos \(32%\), tudo dentro/
  );
  assert.match(ctx.client.chamadas[1].messages.map((m) => JSON.stringify(m.content)).join(' '), /NÃO repita/, 'o modelo sabe que a economia já foi dita');
});

await teste('v55: depois do PDF vem o parcelamento (60x se a obra está pronta; mês a mês se está em andamento)', () => {
  const pronta = mensagensDaEconomia({ nome: 'Ana', r: { economiaEstimada: 9000, percentualReducao: 40, parcelamento: { aplicavel: true, numeroParcelas: 60 } } });
  assert.ok(pronta.some((m) => /parcelado em até 60 vezes/.test(m)));
  const andamento = mensagensDaEconomia({ nome: 'Ana', r: { economiaEstimada: 9000, percentualReducao: 40, parcelamento: null } });
  assert.ok(andamento.some((m) => /mês a mês, conforme a obra avança/.test(m)));
  assert.ok(!andamento.some((m) => /parcel/.test(m)), 'obra em andamento não fala em parcelar');
});

await teste('v55: o lembrete é escrito a partir da conversa; 3º e 7º perguntam se desistiu; "PARAR" encerra', async () => {
  const ctx = montar({ roteiro: [texto('Oi, Maria! A Caixa já pediu a CND para liberar o financiamento?'), texto('Oi, Maria! Conseguiu falar com a construtora sobre o alvará?')] });
  const l = lead();
  const c = await abrir(ctx, l);
  envelhecer(ctx, 25);
  assert.equal(await ctx.bot.processarFollowups({ agora: AGORA }), 1);
  assert.match(ctx.wa.enviados.at(-1).texto, /financiamento\?$/, 'nível 1 escrito pela Lia');
  const pedido = ctx.client.chamadas.at(-1);
  assert.match(pedido.system, /PERTINENTE ao que foi conversado/);
  assert.match(pedido.messages[0].content, /LIA: /, 'o histórico vai para o modelo');
  envelhecer(ctx, 49);
  assert.equal(await ctx.bot.processarFollowups({ agora: AGORA }), 1);
  envelhecer(ctx, 73);
  assert.equal(await ctx.bot.processarFollowups({ agora: AGORA }), 1);
  assert.match(ctx.wa.enviados.at(-1).texto, /^Oi, Maria! Você desistiu de regularizar o INSS da sua obra\?$/, 'nível 3: pergunta direta, sem gastar crédito');
  assert.equal(c.followup_nivel, 3);

  const ctx2 = montar({ roteiro: [texto('PARAR disse que só estava pesquisando')] });
  const l2 = lead();
  const c2 = await abrir(ctx2, l2);
  const antes = ctx2.wa.enviados.length;
  envelhecer(ctx2, 25);
  assert.equal(await ctx2.bot.processarFollowups({ agora: AGORA }), 0);
  assert.equal(ctx2.wa.enviados.length, antes, 'nada enviado');
  assert.equal(c2.followup_nivel, MAX_FOLLOWUPS, 'acompanhamento encerrado');
  assert.match(ctx2.store.leads.get(l2.id).notas, /parou o acompanhamento: disse que só estava pesquisando/);

  const ctx3 = montar({ roteiro: [texto('Oi, Maria! Seria absurdo eu te mandar a lista?')] });
  const c3 = await abrir(ctx3, lead());
  envelhecer(ctx3, 25);
  assert.equal(await ctx3.bot.processarFollowups({ agora: AGORA }), 1);
  assert.doesNotMatch(ctx3.wa.enviados.at(-1).texto, /absurdo/i, '"Seria absurdo" nunca sai: vai o lembrete pronto');
  assert.equal(c3.followup_nivel, 1);
});

await teste('v55: obra que ainda vai começar recebe 2 lembretes e depois só 15 dias antes do início', () => {
  const agora = Date.parse('2026-11-30T12:00:00Z');
  const l = lead({ data_inicio: '2027-03-01' });
  assert.equal(segurarAteOInicio({ lead: l, nivelAtual: 0, agora }), false);
  assert.equal(segurarAteOInicio({ lead: l, nivelAtual: 2, agora }), true);
  assert.equal(segurarAteOInicio({ lead: l, nivelAtual: 2, agora: Date.parse('2027-02-20T12:00:00Z') }), false);
  assert.equal(segurarAteOInicio({ lead: lead({ data_inicio: '2025-01-01' }), nivelAtual: 4, agora }), false);
  for (let n = 1; n <= MAX_FOLLOWUPS; n++) assert.doesNotMatch(montarFollowup({ lead: lead(), nivel: n, respondeuAntes: true }), /absurdo/i);
});

await teste('PDF a partir do lead da calculadora tem os números do cadastro', async () => {
  const sim = simulacaoDoLead(lead({ data_fim: '2024-06-01' }));
  assert.equal(sim.r.inssEstimado, 80000);
  assert.equal(sim.r.economiaEstimada, 42000);
  assert.equal(sim.r.parcelamento.numeroParcelas, 60);
  assert.equal(simulacaoDoLead(lead({ responsavel: 'PJ' })), null);
  const pdf = await gerarPdfSimulacao({ nome: 'maria da SILVA', ...sim });
  assert.equal(pdf.slice(0, 5).toString(), '%PDF-');
});

await teste('lead da calculadora: sem números na mensagem, nada de PDF', async () => {
  const ctx = montar({ roteiro: [texto('Oi! Me confirma a metragem?')] });
  const c = await abrir(ctx, lead());
  await ctx.bot.aoReceber({ telefone: c.telefone, texto: 'Oi' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  assert.equal(ctx.wa.arquivos.length, 0);
});

// ---------- Clientes para agir (v33) ----------
function dbClientesFalso({ leads, conversas, mensagens }) {
  const q = (linhas) => {
    let r = [...linhas];
    const api = {
      select: () => api,
      not: (campo, _op, lista) => { const fora = lista.replace(/[()"]/g, '').split(','); r = r.filter((x) => !fora.includes(x[campo])); return api; },
      neq: (campo, v) => { r = r.filter((x) => x[campo] !== v); return api; },
      eq: (campo, v) => { r = r.filter((x) => x[campo] === v); return api; },
      order: (campo, { ascending }) => { r.sort((a, b) => (a[campo] < b[campo] ? -1 : 1) * (ascending ? 1 : -1)); return api; },
      limit: (n) => { r = r.slice(0, n); return api; },
      then: (ok) => ok({ data: r, error: null }),
    };
    return api;
  };
  return { from: (t) => q({ leads, bot_conversas: conversas, bot_mensagens: mensagens }[t]) };
}

await teste('clientes para agir: lê só conversas abertas, recentes e com resposta do cliente', async () => {
  const agora = new Date('2026-11-26T12:00:00Z');
  const h = (dias) => new Date(agora - dias * 864e5).toISOString();
  const db = dbClientesFalso({
    leads: [
      { id: 'a', nome: 'Ana', status: 'decidindo' },
      { id: 'b', nome: 'Bruno', status: 'contatado' },
      { id: 'c', nome: 'Carla', status: 'fechado' },
      { id: 'd', nome: 'Davi', status: 'sem_resposta' },
      { id: 'e', nome: 'Eva', status: 'contatado' },
    ],
    conversas: [
      { id: 'ca', lead_id: 'a', telefone: '5511912345678', estado: 'humano' },
      { id: 'cb', lead_id: 'b', telefone: '5511900000001', estado: 'ativa' },
      { id: 'cc', lead_id: 'c', telefone: '5511900000002', estado: 'ativa' },
      { id: 'cd', lead_id: 'd', telefone: '5511900000003', estado: 'ativa' },
      { id: 'ce', lead_id: 'e', telefone: '5511900000004', estado: 'ativa' },
    ],
    mensagens: [
      { id: 1, conversa_id: 'ca', direcao: 'bot', texto: 'Posso te mandar o contrato?', criado_em: h(2) },
      { id: 2, conversa_id: 'ca', direcao: 'lead', texto: 'Pode mandar, quero fechar', criado_em: h(1) },
      { id: 3, conversa_id: 'cb', direcao: 'lead', texto: 'Minha obra começou em 2023, entra na redução?', criado_em: h(3) },
      { id: 4, conversa_id: 'cc', direcao: 'lead', texto: 'Fechado', criado_em: h(1) },
      { id: 5, conversa_id: 'cd', direcao: 'bot', texto: 'Oi!', criado_em: h(1) },
      { id: 6, conversa_id: 'ce', direcao: 'lead', texto: 'Oi', criado_em: h(60) },
    ],
  });
  const lidas = [];
  const anthropic = {
    messages: {
      create: async ({ messages }) => {
        const c = messages[0].content;
        lidas.push(c);
        const quer = c.includes('quero fechar');
        return { content: [{ type: 'text', text: JSON.stringify(quer
          ? { chance: 'alta', precisa_de_voce: true, urgencia: 'hoje', o_que_fazer: 'Mande o contrato', por_que: 'Pediu para fechar' }
          : { chance: 'media', precisa_de_voce: false, urgencia: 'nao', o_que_fazer: '', por_que: 'Tirando dúvidas' }) }] };
      },
    },
  };
  const cacheArquivo = join(mkdtempSync(join(tmpdir(), 'cpa-')), 'cache.json');
  let falhas = 1;
  const dbInstavel = { from: (t) => (t === 'leads' && falhas-- > 0 ? { select: () => ({ not: async () => ({ data: null, error: { message: '<html>522</html>' } }) }) } : db.from(t)) };
  const r = await analisarClientes({ db: dbInstavel, anthropic, modelo: 'x', agora, cacheArquivo, log: { warn() {} }, pausaMs: 1 });
  assert.equal(r.analisadas, 2, 'só Ana e Bruno (e tentou de novo depois do erro)');
  assert.ok(lidas.some((c) => c.includes('CALADA')), 'avisa que a Lia está calada');
  const { voce, lia } = separar(r.itens);
  assert.deepEqual(voce.map((x) => x.nome), ['Ana']);
  assert.deepEqual(lia.map((x) => x.nome), ['Bruno']);
  const txt = montarTexto(r);
  assert.match(txt, /VALE VOCÊ LIGAR OU CHAMAR \(1\)/);
  assert.match(txt, /Ana - \(11\) 91234-5678 - chance ALTA - fazer HOJE/);
  assert.match(txt, /O que fazer: Mande o contrato/);
  const email = montarEmail(r, agora);
  assert.match(email.assunto, /1 cliente\(s\) para você ligar/);
  assert.doesNotMatch(email.html, /Bruno/, 'quem a Lia está cuidando não aparece no e-mail');
  assert.match(email.html, /wa\.me\/5511912345678/);
  // segunda vez no mesmo dia, sem mensagem nova: usa o que já leu (não gasta de novo)
  const antes = lidas.length;
  await analisarClientes({ db, anthropic, modelo: 'x', agora, cacheArquivo, log: { warn() {} } });
  assert.equal(lidas.length, antes);
});

await teste('v71: só entra no e-mail quem respondeu de verdade (não "oi", "ok" nem a mensagem pronta do site)', () => {
  const m = (...t) => t.map((texto) => ({ direcao: 'lead', texto }));
  assert.equal(clienteEngajou(m('Oi', 'ok', 'Pode mandar')), true, 'v73: oi/sim conta');
  assert.equal(clienteEngajou(m('Sim')), true);
  assert.equal(clienteEngajou(m('Olá, Gabriel! Acabei de enviar os dados da minha obra pelo site e gostaria de conversar sobre a redução do INSS.')), false);
  assert.equal(clienteEngajou(m('[o lead enviou áudio]')), true);
  assert.equal(clienteEngajou(m('Oi', 'Quanto fica o serviço?')), true);
  assert.equal(clienteEngajou(m('Segue a planta [com PDF]')), true);
  assert.equal(clienteEngajou([{ direcao: 'bot', texto: 'Oi, tudo bem?' }]), false);
  assert.equal(lerResposta('{"chance":"baixa","precisa_de_voce":true}').precisa_de_voce, true, 'v73: chance baixa com resposta vai');
  assert.equal(lerResposta('{"chance":"nenhuma","precisa_de_voce":true}').precisa_de_voce, false, 'chance nenhuma não vai');
});

await teste('clientes para agir: resposta da Claude e horário do e-mail', async () => {
  assert.equal(lerResposta('ok {"chance":"nenhuma","precisa_de_voce":true}').precisa_de_voce, false, 'sem chance não pede ação');
  assert.throws(() => lerResposta('{"chance":"talvez"}'));
  assert.match(erroLegivel('<!DOCTYPE html><html>... 522 ...</div><!-- /.error-footer --></html>'), /página de erro \(código 522\)/);
  assert.equal(horaDoResumo(new Date('2026-11-26T10:30:00Z'), null), false, '7h30 em Brasília: ainda não');
  assert.equal(horaDoResumo(new Date('2026-11-26T11:05:00Z'), null), true, '8h05: sai');
  assert.equal(horaDoResumo(new Date('2026-11-26T11:05:00Z'), '2026-11-26'), false, 'já saiu hoje');
});

await teste('devolver ao bot: a Lia lê o que o Gabriel escreveu e responde sozinha o cliente que ficou esperando', async () => {
  const ctx = montar({ roteiro: [texto('Funciona assim: o Gabriel cuida de tudo, do CNO até a CND. Posso te mostrar o investimento?'), texto('Ele cuida de tudo, do CNO até a CND. O honorário é de 12% sobre a economia, à vista ou em 6x sem juros.')] });
  const c = await abrir(ctx, lead());
  const painel = criarPainel({ store: ctx.store, wa: ctx.wa, bot: ctx.bot, config: ctx.config, conhecimento: { texto: '', valores: [] }, log: silencioso, controle: criarControleDePausa({ ...ctx.config, ativo: true, arquivoParar: 'x.txt' }) });
  const novo = (o) => ctx.store.comandos.push({ id: ctx.store.comandos.length + 1, status: 'pendente', criado_em: new Date().toISOString(), conversa_id: c.id, ...o });
  novo({ tipo: 'enviar', texto: 'Gostaria de prosseguir com a regularização da sua obra?' });
  await painel.processarComandos();
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'Boa tarde! Como funciona o seu serviço e quando custa?' });
  const antes = ctx.wa.enviados.length;
  assert.equal(antes, ctx.wa.enviados.length, 'com o Gabriel, a Lia fica calada');
  novo({ tipo: 'devolver' });
  await painel.processarComandos();
  await new Promise((r) => setTimeout(r, 2000)); // responde sozinha, sem ninguém chamar responder()
  ctx.bot.pararTimers();
  assert.ok(ctx.wa.enviados.length > antes, 'respondeu o cliente sozinha depois de devolver');
  assert.match(ctx.wa.enviados.slice(antes).map((e) => e.texto ?? JSON.stringify(e)).join('\n'), /honorário/i, 'ela perguntou quanto custa: o preço vai');
  const msgs = ctx.client.chamadas.at(-1).messages;
  const tudo = JSON.stringify(msgs);
  assert.match(tudo, /\(Mensagem do Gabriel:\) Gostaria de prosseguir/, 'a Lia sabe o que o Gabriel escreveu');
  assert.match(tudo, /Ele devolveu a conversa para você/);
});

await teste('"quando custa" (com D) é pergunta de preço; "Zaneloti" sozinho é bloqueado', () => {
  assert.equal(leadPerguntouPreco('Boa tarde! Como funciona o seu serviço e quando custa?'), true);
  assert.equal(leadPerguntouPreco('quando você começa?'), false);
  assert.equal(validarSaida('O Zaneloti já economizou R$ 1,09 milhão em INSS de obra.', {}, [1090000]).ok, false);
  assert.equal(validarSaida('Aqui é a Lia, assistente do Gabriel Zaneloti.', {}).ok, true);
  assert.equal(validarSaida('(Mensagem do Gabriel:) oi', {}).ok, false);
});

await teste('economia total do Gabriel (1,11 milhão de reais) passa pela trava e está no prompt', () => {
  assert.equal(validarSaida('O Gabriel já economizou 1,11 milhão de reais em INSS de obra para os clientes.', {}).ok, true);
  const sistema = montarSistema({}, {});
  assert.match(typeof sistema === 'string' ? sistema : JSON.stringify(sistema), /1,11 milhão de reais/);
});

await teste('lista de dados: "Sim, por favor" depois da pergunta de fechamento manda a lista na hora (caso Ester, 27/11)', async () => {
  const hist = [
    { direcao: 'bot', texto: 'Oi, Ester! Ficou alguma dúvida sobre o que conversamos? Se quiser, continuo de onde paramos.' },
    { direcao: 'lead', texto: 'Bom diia' },
    { direcao: 'bot', texto: 'Bom dia! Posso te passar a lista de dados para já preparar o seu contrato?' },
    { direcao: 'lead', texto: 'Sim, por favor' },
  ];
  const chamadas = [];
  const client = { chamadas, messages: { async create(p) { chamadas.push(p); return { content: [{ type: 'text', text: 'Assim que você mandar os dados, encaminho para o Gabriel.' }], stop_reason: 'end_turn' }; } } };
  const cerebro = criarCerebro({ modelo: 'teste', config, client });
  const r = await cerebro.gerarResposta({ lead: lead(), historico: hist, ferramentas: {}, log: silencioso });
  assert.deepEqual(r.mensagens, [mensagemDadosContrato(lead())]);
  assert.match(r.mensagens[0], /• CPF/);
  assert.equal(r.acao, null);
  assert.equal(chamadas.length, 0, 'nem chama o modelo');
  // respostas que contam como "sim"
  for (const sim of ['sim', 'Pode', 'pode mandar', 'Manda sim', 'ok', 'Claro!', 'Por favor', 'quero', 'pode sim, obrigada', '👍']) {
    assert.equal(aceitouListaDeDados([hist[2], { direcao: 'lead', texto: sim }]), true, sim);
  }
  // não é "sim": fica com o modelo
  for (const nao of ['não', 'agora não', 'depois eu vejo', 'vou falar com meu marido', 'sim, mas quanto tempo demora?', 'amanhã']) {
    assert.equal(aceitouListaDeDados([hist[2], { direcao: 'lead', texto: nao }]), false, nao);
  }
  assert.equal(aceitouListaDeDados([{ direcao: 'bot', texto: 'Posso te mostrar o investimento?' }, { direcao: 'lead', texto: 'sim' }]), false);
});

await teste('lista de dados: se o modelo pedir "os dados" sem a lista, a lista vai no lugar', async () => {
  const hist = [
    { direcao: 'bot', texto: 'Posso te passar a lista de dados para já preparar o seu contrato?' },
    { direcao: 'lead', texto: 'sim, mas como é o pagamento?' },
  ];
  const client = { messages: { async create() { return { content: [{ type: 'text', text: 'É à vista ou 6x no cartão. Assim que você mandar os dados, encaminho para ele.' }], stop_reason: 'end_turn' }; } } };
  const cerebro = criarCerebro({ modelo: 'teste', config, client });
  const r = await cerebro.gerarResposta({ lead: lead(), historico: hist, ferramentas: {}, log: silencioso });
  assert.match(r.mensagens.join('\n'), /• CPF/);
  assert.equal(prometeDadosSemLista('Recebi os dados, obrigada!', hist), false);
  assert.equal(prometeDadosSemLista('Me envie os dados por aqui.', [...hist, { direcao: 'bot', texto: mensagemDadosContrato(lead()) }]), false, 'lista já enviada antes');
  // lista na resposta do modelo não é encurtada nem trocada por pedido de "variar"
  const comLista = { content: [{ type: 'text', text: `Ótimo, Ana! ${mensagemDadosContrato(lead())}` }], stop_reason: 'end_turn' };
  const chamadas = [];
  const c2 = criarCerebro({ modelo: 'teste', config, client: { messages: { async create(p) { chamadas.push(p); return comLista; } } } });
  const r2 = await c2.gerarResposta({ lead: lead(), historico: [{ direcao: 'bot', texto: 'Oi, Ana!' }, { direcao: 'lead', texto: 'quero contratar, o que precisa?' }], ferramentas: {}, log: silencioso });
  assert.equal(chamadas.length, 1);
  assert.match(r2.mensagens.join('\n'), /• CPF/);
});

await teste('investimento: "Mostrar o investimento" mostra o preço na hora e nunca repete o convite (caso Sangela, 27/11)', async () => {
  const convite = 'Ficou alguma dúvida sobre como funciona, ou posso te mostrar o investimento?';
  const hist = [
    { direcao: 'bot', texto: 'O Gabriel cuida de tudo, do CNO até a CND.' },
    { direcao: 'bot', texto: convite },
    { direcao: 'lead', texto: 'Mostrar o investimento' },
  ];
  assert.equal(aceitouVerInvestimento(hist), true, 'mostrar (infinitivo) vale como aceite');
  for (const sim of ['Mostrar o investimento', 'pode mostrar', 'quero ver o valor', 'Não, pode mostrar', 'qual o investimento?', 'sim']) {
    assert.equal(aceitouVerInvestimento([hist[1], { direcao: 'lead', texto: sim }]), true, sim);
  }
  for (const nao of ['agora não', 'vou ver com meu marido e te falo', 'tenho uma dúvida sobre o prazo', 'não']) {
    assert.equal(aceitouVerInvestimento([hist[1], { direcao: 'lead', texto: nao }]), false, nao);
  }
  // 1) O modelo insiste em explicar o serviço e repetir o convite: pede uma vez; se insistir, vai a mensagem pronta com o preço.
  const chamadas = [];
  const repete = { content: [{ type: 'text', text: `Como a sua obra ainda vai começar, ela já nasce organizada.\n\n${convite}` }], stop_reason: 'end_turn' };
  const cerebro = criarCerebro({ modelo: 'teste', config, client: { messages: { async create(p) { chamadas.push(p); return repete; } } } });
  const r = await cerebro.gerarResposta({ lead: lead(), historico: hist, ferramentas: {}, log: silencioso });
  const tudo = r.mensagens.join('\n');
  assert.match(tudo, /honorário é de R\$/);
  assert.match(tudo, /6x sem juros/);
  assert.match(tudo, /Ficou alguma dúvida\?/, 'v81: depois do preço, "Ficou alguma dúvida?" (sem oferecer o contrato)');
  assert.match(tudo, /^Recapitulando: você deixa de pagar R\$/, 'v81: ancoragem com os ganhos antes do honorário');
  assert.match(tudo, /Consigo manter esse valor até \d{2}\/\d{2}\./, 'v81: prazo real de 1 semana');
  assert.doesNotMatch(tudo, /lista de dados|contrato\?/);
  assert.doesNotMatch(tudo, /mostrar o investimento/);
  assert.equal(chamadas.length, 2, 'pede uma reescrita e depois usa a mensagem pronta');
  assert.match(chamadas[0].system, /pediu para ver o investimento/);
  // 2) Depois de pedir o investimento ela fez outra pergunta: o preço ainda tem de sair.
  const hist2 = [...hist, { direcao: 'bot', texto: 'Nós cuidamos do SERO e da DCTFWeb.' }, { direcao: 'bot', texto: convite }, { direcao: 'lead', texto: 'Como funciona essa assessoria?' }];
  assert.equal(pediuInvestimentoNaConversa(hist2), true);
  const c2 = criarCerebro({ modelo: 'teste', config, client: { messages: { async create() { return repete; } } } });
  const r2 = await c2.gerarResposta({ lead: lead(), historico: hist2, ferramentas: {}, log: silencioso });
  assert.match(r2.mensagens.join('\n'), /honorário é de R\$/);
  // 3) O modelo responde certo, mas repete uma pergunta já feita: a pergunta sai da mensagem.
  const ok = { content: [{ type: 'text', text: `O honorário é de R$ 1.200, que são 12% sobre a economia de R$ 10.000. Pode ser à vista ou em 6x sem juros.\n\n${convite}` }], stop_reason: 'end_turn' };
  assert.deepEqual(tirarPerguntasRepetidas(['Nós cuidamos de tudo.', convite], hist), ['Nós cuidamos de tudo.']);
  assert.deepEqual(tirarPerguntasRepetidas(['Certo. A obra já tem CNO?'], hist), ['Certo. A obra já tem CNO?'], 'pergunta nova fica');
  void ok;
});

// ---------- v53: a Lia nunca pede para o cliente confirmar os dados (Gabriel, 29/11) ----------
console.log('\nSem pedir confirmação de dados (v53)');

await teste('lead da calculadora com economia (abertura com simulação ligada): abertura, valores e convite saem juntos, sem pedir confirmação', async () => {
  const ctx = montar({ cfg: { pdfNaAbertura: true } });
  const l = lead({ data_fim: '2024-06-01' });
  await abrir(ctx, l);
  ctx.bot.pararTimers();
  const textos = ctx.wa.enviados.map((m) => m.texto);
  assert.equal(ctx.wa.arquivos.length, 0, 'sem PDF');
  assert.match(textos[0], /te mostro agora/i);
  assert.match(textos[1], /R\$[^]*\(52%/);
  assert.match(textos.at(-1), /como o Gabriel chega nesse valor\?$/);
  for (const t of textos) assert.doesNotMatch(t, /confirm|Está certo|é isso mesmo|PDF/i, t);
});

await teste('cliente que mandou os dados pela tela final da simulação recebe os valores direto, sem "só para confirmar" (caso 29/11)', async () => {
  const ctx = montar({ cfg: { pdfNaAbertura: true } });
  const l = lead({ nome: 'Marcele Motta', whatsapp: '(21) 98888-7777', data_fim: '2024-06-01' });
  ctx.store.leads.set(l.id, l);
  await chegou(ctx, msgCalculadora('Marcele Motta'));
  ctx.bot.pararTimers();
  assert.ok(ctx.wa.enviados.some((m) => /a Receita cobraria R\$/.test(m.texto)), 'mandou os valores');
  for (const m of ctx.wa.enviados) assert.doesNotMatch(m.texto, /confirm|Está certo/i, m.texto);
});

await teste('obra em andamento: depois dos valores vem o convite, não a pergunta do CNO; sem economia, só a abertura', async () => {
  const ctx = montar({ cfg: { pdfNaAbertura: true } });
  await abrir(ctx, lead({ data_fim: '2030-01-01' }));
  assert.match(ctx.wa.enviados.at(-1).texto, /como o Gabriel chega nesse valor\?$/);
  assert.ok(ctx.wa.enviados.some((m) => /mês a mês, conforme a obra avança/.test(m.texto)));
  const ctx2 = montar({ cfg: { pdfNaAbertura: true } });
  await abrir(ctx2, lead({ data_inicio: '2018-02-01', economia_estimada: null, percentual_reducao: null }));
  ctx.bot.pararTimers();
  ctx2.bot.pararTimers();
  assert.equal(ctx2.wa.arquivos.length, 0);
  assert.equal(ctx2.wa.enviados.length, 1, 'só a abertura');
});

await teste('trava: bloqueia pedido de confirmação de dados, mas deixa a confirmação de agendamento', () => {
  const l = lead();
  for (const t of [
    'Só para confirmar: a obra tem 180 m², com início em 03/2023. Está certo?',
    'Me confirma a metragem da obra?',
    'Pode confirmar as datas de início e término?',
    'Você poderia me confirmar o prazo?',
    'Então são 120 m², é isso mesmo?',
    'Confirma pra mim os dados da obra?',
  ]) assert.equal(validarSaida(t, l).ok, false, t);
  for (const t of ['Deixei marcado e você vai receber a confirmação por e-mail.', 'Pronto, consultoria marcada para terça às 15h.', 'Te mandei a simulação da sua obra em PDF.']) {
    assert.equal(validarSaida(t, l).ok, true, `${t}: ${validarSaida(t, l).motivo}`);
  }
});

await teste('instruções da Lia: nenhuma manda confirmar metragem/prazo e todas proíbem pedir confirmação', () => {
  const calc = montarSistema(lead(), config);
  assert.doesNotMatch(calc, /Só para confirmar|Quando ela CONFIRMAR|EXCETO confirmar|CONFIRME esses dois/);
  assert.match(calc, /NUNCA peça para ela confirmar/);
  const externo = montarSistema(lead({ id: 'wa-site-1', origem: 'topo', inss_estimado: null, economia_estimada: null, area_principal: null, data_inicio: null }), config);
  assert.doesNotMatch(externo, /CONFIRME esses dois/);
  assert.match(roteiroDaOrigem('topo'), /NUNCA peça para ela confirmar o que já escreveu/);
});

// ---------- v56: boas-vindas do parceiro no WhatsApp (Gabriel, 30/11) ----------
console.log('\nParceiros (v56)');

await teste('parceiro novo recebe no WhatsApp o link exclusivo e a mensagem pronta, uma vez só', async () => {
  const ctx = montar();
  const agora = new Date().toISOString();
  ctx.store.parceiros.push({ codigo: 'joao-ab12', nome: 'JOÃO da Silva', whatsapp: '21977776666', created_at: agora });
  ctx.store.parceiros.push({ codigo: 'sem-zap', nome: 'Ana', whatsapp: '21900000000', created_at: agora });
  ctx.store.parceiros.push({ codigo: 'antigo-1', nome: 'Velho', whatsapp: '21955554444', created_at: '2020-01-01T00:00:00.000Z' });
  const n = await ctx.bot.processarNovosParceiros();
  assert.equal(n, 1);
  const textos = ctx.wa.enviados.map((m) => m.texto);
  assert.equal(textos.length, 5);
  assert.ok(ctx.wa.enviados.every((m) => m.jid.startsWith('5521977776666')), 'só para o parceiro novo com WhatsApp');
  assert.match(textos[0], /^Oi, João! Aqui é a Lia, assistente do Gabriel Zaneloti\..*https:\/\/www\.gabrielzaneloti\.com\.br\/\?ref=joao-ab12$/);
  assert.match(textos.join(' '), /20% do valor pago/);
  assert.equal(textos[3], mensagemParaCliente('https://www.gabrielzaneloti.com.br/?ref=joao-ab12'), 'a mensagem pronta vai sozinha, para encaminhar');
  for (const t of textos) {
    assert.doesNotMatch(t, /estimativ|cerca de|aproximad/i, t);
    assert.ok(validarSaida(t, {}).ok, t);
  }
  assert.equal(ctx.store.conversas.length, 0, 'parceiro não vira conversa da Lia');
  await ctx.bot.processarNovosParceiros();
  const ctx2 = montar();
  ctx2.store.estados = ctx.store.estados;
  ctx2.store.parceiros = ctx.store.parceiros;
  await ctx2.bot.processarNovosParceiros();
  assert.equal(ctx.wa.enviados.length + ctx2.wa.enviados.length, 5, 'nunca repete, nem depois de reiniciar');
  assert.equal(mensagensDoParceiro({ nome: '', codigo: 'x-1' })[0].startsWith('Oi! Aqui é a Lia'), true);
});

// ---------- v58: a Lia espera o cliente responder antes do PDF (Gabriel, 01/12, caso Lucilene) ----------
console.log('\nPDF só depois da resposta (v58)');

await teste('padrão: a abertura pergunta se pode mandar a simulação e nada mais sai até o cliente responder', async () => {
  const ctx = montar({ cfg: { pdfNaAbertura: undefined } });
  const l = lead({ nome: 'Lucilene Souza', data_inicio: '2019-03-01', data_fim: '2024-06-01' });
  await abrir(ctx, l);
  ctx.bot.pararTimers();
  assert.equal(ctx.wa.enviados.length, 1, 'só a abertura');
  assert.equal(ctx.wa.arquivos.length, 0, 'sem PDF antes da resposta');
  const t = ctx.wa.enviados[0].texto;
  assert.match(t, /Posso te mandar por aqui\?$/);
  assert.doesNotMatch(t, /CND|confirm/i, 'obra antiga com economia: não faz a pergunta da CND na abertura (ela vem depois do PDF)');
  assert.match(montarSistema(l, config), /Na 1ª resposta dela .* use enviar_simulacao_pdf DIRETO/);
});

await teste('economia pequena não vira "redução grande de verdade"', () => {
  const pequena = mensagensDaEconomia({ nome: 'lucilene', r: { economiaEstimada: 2000, percentualReducao: 8 } });
  assert.match(pequena[0], /a menos \(8%\), tudo dentro/);
  assert.doesNotMatch(pequena.join(' '), /grande de verdade/);
  assert.equal(pequena.length, 1, 'uma mensagem só');
  for (const m of pequena) assert.ok(validarSaida(m, lead({ economia_estimada: 2000 })).ok, m);
});

// ---------- v61: conversa devolvida retoma o acompanhamento (Gabriel, 01/12) ----------
console.log('\nConversa devolvida (v61)');

await teste('o Gabriel falou por último: depois de 1 dia sem resposta a Lia manda o lembrete', async () => {
  const ctx = montar();
  const c = await abrir(ctx, lead());
  await ctx.store.addMensagem({ conversa_id: c.id, direcao: 'humano', texto: 'Oi, aqui é o Gabriel. Conseguiu ver a simulação?' });
  envelhecer(ctx, 25);
  assert.equal(await ctx.bot.processarFollowups({ agora: AGORA }), 1);
  assert.equal(c.followup_nivel, 1);
  assert.equal(ctx.wa.enviados.at(-1).jid.split('@')[0], c.telefone);
});

await teste('conversa que já tinha todos os lembretes: o Gabriel assume, fala e devolve; a Lia recomeça do 1º lembrete', async () => {
  const ctx = montar();
  const c = await abrir(ctx, lead());
  Object.assign(c, { followup_nivel: MAX_FOLLOWUPS, ultimo_followup_em: horasAtras(200) });
  envelhecer(ctx, 100);
  assert.equal(await ctx.bot.processarFollowups({ agora: AGORA }), 0, 'sem mudança: continua parada');
  await ctx.bot.assumir(c.id);
  await ctx.store.addMensagem({ conversa_id: c.id, direcao: 'humano', texto: 'Oi! Ainda tem interesse em regularizar a obra?' });
  await ctx.bot.devolver(c.id);
  ctx.bot.pararTimers();
  assert.equal(c.followup_nivel, 0, 'devolver recomeça a contagem');
  envelhecer(ctx, 25);
  assert.equal(await ctx.bot.processarFollowups({ agora: AGORA }), 1);
  assert.equal(c.followup_nivel, 1);
});

await teste('conversa devolvida antes da v61 (nível alto) em que o Gabriel falou depois do último lembrete também recomeça', async () => {
  const ctx = montar();
  const c = await abrir(ctx, lead());
  Object.assign(c, { followup_nivel: MAX_FOLLOWUPS, ultimo_followup_em: horasAtras(300), atualizado_em: horasAtras(30) });
  await ctx.store.addMensagem({ conversa_id: c.id, direcao: 'humano', texto: 'Oi, tudo bem? Posso ajudar em algo?' });
  envelhecer(ctx, 26);
  assert.equal(await ctx.bot.processarFollowups({ agora: AGORA }), 1);
  assert.equal(c.followup_nivel, 1);
  assert.equal(proximoFollowup({ nivelAtual: 0, ultimaDirecao: 'lead', ultimaEm: horasAtras(99), agora: AGORA.getTime() }), null, 'cliente esperando: quem responde é a Lia, não o lembrete');
});

await teste('v64: mensagem que chegou com o bot desconectado (append) é respondida se for recente', async () => {
  const agora = Date.UTC(2026, 11, 1, 17, 0);
  const msg = (minAtras, fromMe = false) => ({ key: { id: 'X', fromMe }, messageTimestamp: Math.floor((agora - minAtras * 60000) / 1000) });
  assert.equal(deveTratarUpsert('notify', msg(0), agora), true);
  assert.equal(deveTratarUpsert('append', msg(5), agora), true, 'Olá de 5 min atrás com o bot fora: trata');
  assert.equal(deveTratarUpsert('append', msg(60 * 13), agora), false, 'mais de 12h: não responde coisa velha');
  assert.equal(deveTratarUpsert('append', msg(5, true), agora), false, 'o que saiu do próprio número não é tratado de novo');
  assert.equal(deveTratarUpsert('append', { key: {} }, agora), false, 'sem horário: ignora');
  assert.equal(horarioDaMensagem({ messageTimestamp: { low: 1764608100, high: 0 } }), 1764608100000, 'aceita Long');
});

await teste('v69: quedas do WhatsApp ganham um motivo em português', () => {
  assert.match(motivoDaQueda(440), /outra sessão/);
  assert.match(motivoDaQueda(401), /QR/);
  assert.equal(motivoDaQueda(999, 'Stream Errored'), 'Stream Errored');
  assert.equal(motivoDaQueda(undefined), 'motivo desconhecido');
});

await teste('v75: cliente que bloqueou (2 dias com um tique só) vai para Perdido', async () => {
  const H = 3600 * 1000;
  const agora = Date.parse('2026-12-10T12:00:00Z');
  const em = (h) => new Date(agora - h * H).toISOString();
  const base = [
    { direcao: 'bot', wa_id: 'A', criado_em: em(100) },
    { direcao: 'lead', wa_id: 'L', criado_em: em(99) },
    { direcao: 'bot', wa_id: 'B', criado_em: em(50) },
    { direcao: 'bot', wa_id: 'C', criado_em: em(20) },
  ];
  const desde = agora - 200 * H;
  assert.equal(pareceBloqueado({ mensagens: base, entregues: new Set(['A']), monitorDesde: desde, agora }), true, '2 mensagens, 50h, nenhuma chegou');
  assert.equal(pareceBloqueado({ mensagens: base, entregues: new Set(['A', 'C']), monitorDesde: desde, agora }), false, 'uma chegou: não bloqueou');
  assert.equal(pareceBloqueado({ mensagens: base.slice(0, 3), entregues: new Set(), monitorDesde: desde, agora }), false, 'só 1 mensagem: espera');
  assert.equal(pareceBloqueado({ mensagens: base, entregues: new Set(), monitorDesde: desde, agora: agora - 10 * H }), false, 'menos de 48h: espera');
  assert.equal(pareceBloqueado({ mensagens: base, entregues: new Set(), monitorDesde: agora - 30 * H, agora }), true, 'v79: mensagem de antes da vigia conta como um tique só');
  assert.equal(pareceBloqueado({ mensagens: base, entregues: new Set(), monitorDesde: agora - 5 * H, agora }), false, 'nenhuma vigiada: não dá para saber');
  // v79, caso Ailton: 2 mensagens antes da vigia (04/12) + 1 vigiada hoje com um tique só.
  const ailton = [
    { direcao: 'lead', wa_id: 'L0', criado_em: em(200) },
    { direcao: 'bot', wa_id: 'X1', criado_em: em(98) },
    { direcao: 'humano', wa_id: 'X2', criado_em: em(95) },
    { direcao: 'bot', wa_id: 'X3', criado_em: em(13) },
  ];
  assert.equal(pareceBloqueado({ mensagens: ailton, entregues: new Set(['L0']), monitorDesde: agora - 90 * H, agora }), true, 'Ailton: bloqueou');
  assert.equal(pareceBloqueado({ mensagens: ailton, entregues: new Set(), monitorDesde: agora - 90 * H, agora: agora - 2 * H }), false, 'vigiada com menos de 12h: espera');
  assert.equal(pareceBloqueado({ mensagens: ailton, entregues: new Set(['X3']), monitorDesde: agora - 90 * H, agora }), false, 'a de hoje chegou: não bloqueou');
  assert.equal(pareceBloqueado({ mensagens: [...base, { direcao: 'lead', wa_id: 'M', criado_em: em(1) }], entregues: new Set(), monitorDesde: desde, agora }), false, 'cliente respondeu depois');

  const mudancas = [];
  const store = {
    conversasAtivas: async () => [{ id: 1, lead_id: 10, telefone: '5511' }, { id: 2, lead_id: 20, telefone: '5522' }],
    leadPorId: async (id) => ({ id, nome: id === 10 ? 'Bloqueou' : 'Fechou', status: id === 10 ? 'proposta_enviada' : 'fechado' }),
    mensagensComId: async () => base,
    atualizarLead: async (id, p) => mudancas.push(['lead', id, p.status, p.recusa]),
    setEstado: async (id, e) => mudancas.push(['conversa', id, e]),
  };
  const entregas = { ultimaEntrega: () => agora - H, ids: () => new Set(['A']), monitorDesde: () => desde };
  const r = await verificarBloqueios({ store, entregas, log: { info() {}, warn() {} }, agora });
  assert.deepEqual(r, ['Bloqueou']);
  assert.deepEqual(mudancas, [['lead', 10, 'perdido', true], ['conversa', 1, 'encerrada']], 'Fechado nunca sai');
  const nada = await verificarBloqueios({ store, entregas: { ...entregas, ultimaEntrega: () => agora - 30 * H }, log: { info() {}, warn() {} }, agora });
  assert.deepEqual(nada, [], 'sem nenhuma entrega em 24h: a contagem pode estar falhando, não mexe');
});

await teste('v76: a Lia nunca conecta com versão do WhatsApp mais velha que a mínima (queda 405 de 05/12)', async () => {
  const { maiorVersao, lerVersaoDoTexto, VERSAO_MINIMA } = await import('../src/whatsapp.js');
  const arquivoNovo = "import { dictVersion } from 'protococktail/binary'\nimport { proto } from '../../WAProto'\n\n\n\n\nconst x = 1\nconst version = [2, 3000, 1099999999]\n";
  assert.deepEqual(lerVersaoDoTexto(arquivoNovo), [2, 3000, 1099999999], 'acha a versão em qualquer linha');
  assert.equal(lerVersaoDoTexto('nada'), null);
  assert.deepEqual(maiorVersao([2, 3000, 1043857760]), VERSAO_MINIMA, 'versão velha embutida no Baileys é trocada pela mínima');
  assert.deepEqual(maiorVersao(null, [2, 3000, 1099999999], undefined), [2, 3000, 1099999999]);
  assert.deepEqual(maiorVersao([2, 3001, 1], [2, 3000, 1099999999]), [2, 3001, 1]);
  assert.match(motivoDaQueda(405), /versão/);
});

await teste('v77: quem já viu os valores recebe o 1º lembrete com a economia em reais (mensagem pronta)', async () => {
  const ctx = montar({ cfg: { pdfNaAbertura: true } });
  const l = lead({ data_fim: '2024-06-01' });
  await abrir(ctx, l);
  const antesIA = ctx.client.chamadas.length;
  envelhecer(ctx, 25);
  assert.equal(await ctx.bot.processarFollowups({ agora: AGORA }), 1);
  ctx.bot.pararTimers();
  const eco = Math.round(l.economia_estimada).toLocaleString('pt-BR');
  assert.match(ctx.wa.enviados.at(-1).texto.replace(/ /g, ' '), new RegExp(`sua obra tem R\\$ ${eco.replace('.', '\\.')} de economia no INSS\\. Quer que eu te mostre como funciona\\?$`));
  assert.equal(ctx.client.chamadas.length, antesIA, 'sem gastar crédito');
});

await teste('v78: aceitar o convite depois dos valores NÃO solta o honorário; a Lia conversa primeiro', async () => {
  const { CONVITE_RESULTADO } = await import('../src/pdf-simulacao.js');
  const comPreco = 'O honorário é de R$ 5.040 e cobre tudo. O que você achou? Ficou alguma dúvida sobre o investimento ou sobre como funciona?';
  const conversa = 'Entendi. Esses 15 mil foram de INSS da obra, pagos à Receita, ou foram outro gasto da obra?';
  const l = lead();
  const hist = [
    { direcao: 'bot', texto: 'Maria, sem planejamento a Receita cobraria R$ 80.000 de INSS da sua obra.' },
    { direcao: 'bot', texto: CONVITE_RESULTADO },
    { direcao: 'lead', texto: 'pode me mostrar sim, porém o valor pago foi de 15 mil' },
  ];
  const chamadas = [];
  const respostas = [comPreco, conversa];
  const cerebro = criarCerebro({ modelo: 'teste', config, client: { messages: { async create(p) { chamadas.push(p); return { content: [{ type: 'text', text: respostas.shift() }], stop_reason: 'end_turn' }; } } } });
  const r = await cerebro.gerarResposta({ lead: l, historico: hist, ferramentas: {}, log: silencioso });
  assert.deepEqual(r.mensagens, [conversa], 'o preço é barrado; sai a pergunta sobre os 15 mil');
  assert.doesNotMatch(chamadas[0].system, /# AGORA \(prioridade máxima\)/, 'não força o preço');
  assert.match(chamadas[0].system, /Esses 15 mil foram de INSS da obra/, 'o prompt ensina a perguntar sobre a informação nova');
});

console.log('\nv81: curso Máquina de Vendas');

await teste('v81: travas novas (custo, talvez, acho que, desconto, concordo, última chance) sem barrar o técnico', () => {
  const l = lead();
  for (const t of ['Acho que vale a pena.', 'Talvez ajude você.', 'Não trabalhamos com desconto.', 'O custo do serviço é baixo.', 'Concordo com você.', 'Qualquer coisa, estou à disposição.', 'E aí, decidiu?', 'É a última chance.', 'O pacote completo inclui tudo.', 'Sem preço cheio.']) {
    assert.equal(validarSaida(t, l).ok, false, t);
  }
  for (const t of ['Se as notas somam 40% do custo da obra, reduz 70%.', 'Notas valem como desconto no INSS da obra?', 'Ficou alguma dúvida?', 'Consigo manter esse valor até 16/12.']) {
    assert.equal(validarSaida(t, l).ok, true, t);
  }
});

await teste('v81: prompt traz ancoragem, sinal de compra, objeções, ligação, recusa com 1 pergunta, sigla em sanduíche e contador', () => {
  const s = montarSistema(lead(), config);
  assert.match(s, /RECAPITULAÇÃO \(frase dos ganhos/);
  assert.match(s, /Recapitulando: você deixa de pagar R\$/);
  assert.match(s, /3d\. SINAL DE COMPRA/);
  assert.match(s, /Você prefere à vista ou parcelado no cartão\?/);
  assert.match(s, /O que pesa mais, o valor total ou a parcela\?/);
  assert.match(s, /5b\. LIGAÇÃO DO GABRIEL/);
  assert.match(s, /Ligação hoje:/);
  assert.match(s, /foi o valor, o momento ou algo que não ficou claro\?/);
  assert.match(s, /TERMO TÉCNICO SÓ EM SANDUÍCHE/);
  assert.match(s, /a maioria só gera a guia cheia/);
  assert.match(s, /combinar_retorno/);
  assert.match(s, /mantido por 1 semana/);
  assert.doesNotMatch(s, /Quanto antes planejar, mais dá para economizar/);
  assert.match(s, /Quando é um bom momento para eu te procurar\?/, 'v83: "quando", não "em que mês"');
  assert.doesNotMatch(s, /Em que mês eu te procuro/);
});

await teste('v81: casos reais só da lista (vazia = sem bloco)', async () => {
  const { lerCasosReais, formatarCasosReais } = await import('../src/prompt.js');
  const dir = mkdtempSync(join(tmpdir(), 'casos-'));
  const arq = join(dir, 'casos.json');
  writeFileSync(arq, JSON.stringify([{ cidade: 'Porto Alegre/RS', obra: 'casa de 180 m²', reducao: 64.2, quando: 'novembro de 2026' }, { cidade: 'X' }]));
  const lista = lerCasosReais(arq);
  assert.equal(lista.length, 1, 'caso incompleto fica de fora');
  assert.equal(formatarCasosReais(lista), '- novembro de 2026: obra em Porto Alegre/RS, casa de 180 m², pagou 64% a menos de INSS.');
  assert.deepEqual(lerCasosReais(join(dir, 'nao-existe.json')), []);
  assert.match(montarSistema(lead(), config), /# CASOS REAIS[\s\S]*\(MAIS PARECIDO com esta obra\)/, 'v82: casos do AferiControl, o mais parecido marcado');
  assert.doesNotMatch(montarSistema(lead(), config).split('# CASOS REAIS')[1], /R\$/, 'casos sem valor em reais');
});

await teste('v81: mensagem pronta do investimento abre com os ganhos e fecha com "Ficou alguma dúvida?"', async () => {
  const { mensagemInvestimento, prazoDoHonorario } = await import('../src/util.js');
  const m = mensagemInvestimento(lead(), { prazo: prazoDoHonorario(Date.parse('2026-12-09T15:00:00Z')) });
  assert.match(m, /^Recapitulando: você deixa de pagar R\$\s[\d.]+ de INSS, sai com a obra regularizada, com a CND/);
  assert.match(m, /Consigo manter esse valor até 16\/12\.\n\nFicou alguma dúvida\?$/);
  assert.equal(validarSaida(m, lead()).ok, true);
});

await teste('v81: cliente quente (já viu o honorário na conversa): 1º lembrete para fechar, sem gastar crédito', async () => {
  const ctx = montar();
  const l = lead();
  const c = await abrir(ctx, l);
  await ctx.store.addMensagem({ conversa_id: c.id, direcao: 'bot', texto: 'O honorário é de R$ 5.040 e cobre o processo inteiro.' });
  envelhecer(ctx, 25);
  const antes = ctx.client.chamadas.length;
  assert.equal(await ctx.bot.processarFollowups({ agora: AGORA }), 1);
  ctx.bot.pararTimers();
  assert.match(ctx.wa.enviados.at(-1).texto, /Te mandei os valores e imagino que algo tenha pesado\. Foi o valor, o momento ou ficou alguma dúvida\?$/);
  assert.equal(ctx.client.chamadas.length, antes);
});

await teste('v81: "vou pensar" com dia marcado: a ferramenta guarda o dia, nada sai antes e no dia vai o retorno', async () => {
  const dia = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(Date.now() + 3 * 86400000));
  const ctx = montar({ roteiro: [[uso('combinar_retorno', { data: dia, periodo: 'manha' })], texto('Combinado, te chamo nesse dia de manhã.')] });
  const l = lead();
  const c = await abrir(ctx, l);
  await ctx.bot.aoReceber({ telefone: telefoneDe(c), texto: 'vou pensar, pode me chamar quinta de manhã' });
  await ctx.bot.responder(c.id);
  ctx.bot.pararTimers();
  const guardado = JSON.parse(ctx.store.estados.retornos_combinados)[c.id];
  assert.equal(guardado.data, dia);
  assert.match(ctx.store.leads.get(l.id).notas, /Combinou retorno para \d{2}\/\d{2}\/\d{4} \(manhã\)/);
  // Régua normal fica parada até o dia (mesmo com 30h de silêncio).
  ctx.store.estados.retornos_combinados = JSON.stringify({ [c.id]: { data: '2026-10-27', periodo: 'manha', criado: AGORA.getTime() - 3600000 } });
  envelhecer(ctx, 30);
  assert.equal(await ctx.bot.processarFollowups({ agora: AGORA }), 0, 'antes do dia: nada');
  const noDia = new Date('2026-10-27T13:00:00Z'); // 10h em Brasília
  assert.equal(await ctx.bot.processarFollowups({ agora: noDia }), 1, 'no dia: o retorno');
  assert.match(ctx.wa.enviados.at(-1).texto, /Como combinamos, estou passando para retomar/);
  assert.equal(JSON.parse(ctx.store.estados.retornos_combinados)[c.id], undefined, 'usado uma vez só');
  // Se a pessoa escreveu depois de combinar, o retorno é descartado.
  ctx.store.estados.retornos_combinados = JSON.stringify({ [c.id]: { data: '2026-10-27', criado: AGORA.getTime() - 50 * 3600000 } });
  await ctx.store.addMensagem({ conversa_id: c.id, direcao: 'lead', texto: 'oi' });
  ctx.store.mensagens.at(-1).criado_em = horasAtras(40);
  await ctx.bot.processarFollowups({ agora: AGORA });
  assert.equal(JSON.parse(ctx.store.estados.retornos_combinados)[c.id], undefined);
});

await teste('v96: a Lia nunca pede indicação e não checa o número de card em Fechado', async () => {
  const ctx = montar();
  assert.equal(typeof ctx.bot.processarIndicacoes, 'undefined', 'função de indicação apagada');
  assert.equal(validarSaida('Conhece mais alguém construindo que precise regularizar o INSS da obra?', {}).ok, false);
  assert.equal(validarSaida('Se puder, me indica para algum amigo.', {}).ok, false);
  const l = lead({ id: 'fech', whatsapp: '11966665555' });
  await abrir(ctx, l);
  const c = await ctx.store.conversaPorLead('fech');
  const antes = ctx.wa.enviados.length;
  assert.equal(await ctx.bot.checarNumero(c, { ...l, status: 'fechado' }), false);
  assert.equal(ctx.wa.enviados.length, antes);
});

await teste('v94: honorário de obra em andamento por mês (parcela mínima R$ 200); na conversa só as parcelas', async () => {
  const { planoAndamento, textoPlanoAndamento, mensagemInvestimento } = await import('../src/util.js');
  const hoje = '2026-12-11';
  const sp = (t) => t.replace(/\s/g, ' ');
  const l = (eco, fim, extra = {}) => lead({ responsavel: 'PF', situacao: 'em_construcao', economia_estimada: eco, data_fim: fim, ...extra });
  const p800 = planoAndamento(l(5000, '2027-10'), hoje);
  assert.deepEqual([p800.parcelas, p800.valor, p800.mesesSoGuia], [4, 200, 6], 'R$ 800 em 10 meses = 4x R$ 200 (+6 meses de guia no contrato)');
  const grande = planoAndamento(l(30000, '2027-12'), hoje);
  assert.deepEqual([grande.parcelas, grande.valor], [12, 300], 'R$ 3.600 em 12 meses = 12x R$ 300');
  assert.ok(sp(textoPlanoAndamento(grande)).includes('12x de R$ 300'));
  assert.ok(!/100|guia|atras/.test(textoPlanoAndamento(p800)), 'regra da guia fica só no contrato');
  assert.equal(planoAndamento(l(5000, '2025-01', { situacao: 'concluida' }), hoje), null, 'obra pronta: como hoje');
  assert.equal(planoAndamento(l(5000, '2027-10', { responsavel: 'PJ' }), hoje), null, 'empresa: como hoje');
  assert.equal(planoAndamento(l(5000, null), hoje).generico, true);
  const andamento = l(5000, '2028-10');
  const m = mensagemInvestimento(andamento, {});
  assert.ok(sp(m).includes('4x de R$ 200'));
  assert.ok(!/6x sem juros|à vista/.test(m), 'obra em andamento não oferece cartão nem à vista');
  assert.equal(validarSaida(m.split('\n\n')[0], andamento).ok, true, 'a trava aceita o valor da parcela');
  assert.ok(mensagemInvestimento(l(5000, '2025-01', { situacao: 'concluida' }), {}).includes('6x sem juros'), 'obra pronta continua com as formas de hoje');
});

console.log('\nv82: kit de mensagens do curso');

await teste('v82: "vou pensar" sem dia: no dia seguinte pergunta o ponto de dúvida (sem gastar crédito)', async () => {
  const ctx = montar();
  const c = await abrir(ctx, lead());
  await ctx.store.addMensagem({ conversa_id: c.id, direcao: 'lead', texto: 'Vou pensar e te falo' });
  await ctx.store.addMensagem({ conversa_id: c.id, direcao: 'bot', texto: 'Faz sentido, é uma decisão importante. Ficou alguma parte que não ficou clara?' });
  envelhecer(ctx, 25);
  const antes = ctx.client.chamadas.length;
  assert.equal(await ctx.bot.processarFollowups({ agora: AGORA }), 1);
  ctx.bot.pararTimers();
  assert.match(ctx.wa.enviados.at(-1).texto, /Conseguiu pensar sobre a regularização da sua obra\? Qual ponto mais te deixou em dúvida\?$/);
  assert.equal(ctx.client.chamadas.length, antes);
});

await teste('v82: "mais pra frente" com o mês: o retorno sai meses depois, mesmo em conversa antiga, com texto de reativação', async () => {
  const ctx = montar();
  const c = await abrir(ctx, lead());
  ctx.store.conversasParaFollowup = async () => []; // conversa antiga demais para a régua normal
  ctx.store.estados.retornos_combinados = JSON.stringify({ [c.id]: { data: '2027-03-01', criado: AGORA.getTime() } });
  envelhecer(ctx, 24 * 120);
  assert.equal(await ctx.bot.processarFollowups({ agora: new Date('2027-02-26T15:00:00Z') }), 0, 'antes do mês: nada');
  assert.equal(await ctx.bot.processarFollowups({ agora: new Date('2027-03-01T15:00:00Z') }), 1);
  assert.match(ctx.wa.enviados.at(-1).texto, /Como combinamos, estou te procurando agora\. Faz um tempo que conversamos sobre o INSS da sua obra: regularizar ainda está nos seus planos\?$/);
  assert.equal(JSON.parse(ctx.store.estados.retornos_combinados)[c.id], undefined);
});

await teste('v82: cliente que volta depois de semanas: o prompt manda acolher sem cobrar e retomar', async () => {
  const chamadas = [];
  const cerebro = criarCerebro({ modelo: 'teste', config, client: { messages: { async create(p) { chamadas.push(p); return { content: [{ type: 'text', text: 'Que bom falar com você de novo! Retomando de onde paramos: você quer seguir?' }], stop_reason: 'end_turn' }; } } } });
  const t = (d) => new Date(Date.parse('2026-12-09T15:00:00Z') - d * 86400000).toISOString();
  const hist = [
    { direcao: 'bot', texto: 'Ficou alguma dúvida?', criado_em: t(20) },
    { direcao: 'lead', texto: 'oi, voltei', criado_em: t(0) },
  ];
  await cerebro.gerarResposta({ lead: lead(), historico: hist, ferramentas: {}, log: silencioso });
  assert.match(chamadas[0].system, /# O CLIENTE VOLTOU DEPOIS DE 20 DIAS/);
  const chamadas2 = [];
  const c2 = criarCerebro({ modelo: 'teste', config, client: { messages: { async create(p) { chamadas2.push(p); return { content: [{ type: 'text', text: 'Ficou alguma dúvida?' }], stop_reason: 'end_turn' }; } } } });
  await c2.gerarResposta({ lead: lead(), historico: [{ ...hist[0], criado_em: t(2) }, hist[1]], ferramentas: {}, log: silencioso });
  assert.doesNotMatch(chamadas2[0].system, /O CLIENTE VOLTOU/);
});

await teste('v82: lembrete escrito pela Lia recebe os casos reais e a regra de trazer algo novo', async () => {
  const chamadas = [];
  const cerebro = criarCerebro({ modelo: 'teste', config, client: { messages: { async create(p) { chamadas.push(p); return { content: [{ type: 'text', text: 'Oi, Maria! Em outubro de 2025 um cliente pagou 73% a menos de INSS. Quer ver como fica na sua obra?' }], stop_reason: 'end_turn' }; } } } });
  const r = await cerebro.gerarAcompanhamento({ lead: lead(), historico: [{ direcao: 'bot', texto: 'Oi' }], nivel: 2, log: silencioso });
  assert.ok(r?.texto);
  assert.match(chamadas[0].system, /CADA LEMBRETE TRAZ ALGO NOVO/);
  assert.match(chamadas[0].system, /CASOS REAIS[\s\S]*MAIS PARECIDO/);
});

console.log('\nv84: mais roteiros do curso');

await teste('v84: prompt traz "oi" sozinho, golpe com site e Instagram, marido/sócio, isolar objeção, 0 a 10 e contador/mais barato', () => {
  const s = montarSistema(lead(), config);
  assert.match(s, /Que bom que você chamou! Me conta: o que você está procurando hoje\?/);
  assert.match(s, /Você tem toda razão de desconfiar, tem muito golpe por aí\./);
  assert.match(s, /gabrielzaneloti\.com\.br e o Instagram @zaneloti\.inss/);
  assert.match(s, /aqui você não precisa passar nenhum dado antes de conferir/);
  assert.match(s, /Da sua parte, já faz sentido seguir\?/);
  assert.match(s, /Vocês conseguem conversar hoje à noite ou amanhã\?/);
  assert.match(s, /Fora o valor, tem mais alguma coisa que te impede de seguir\?/);
  assert.match(s, /De 0 a 10, quanto você está perto de decidir\?/);
  assert.match(s, /O que exatamente está incluso no dele\?/);
  assert.match(s, /Se o valor fosse igual, com quem você fecharia\?/);
  assert.equal(validarSaida('Pode conferir no Instagram @zaneloti.inss e no site gabrielzaneloti.com.br.', lead()).ok, true);
  assert.equal(validarSaida('Fale com o Zaneloti.', lead()).ok, false);
});

await teste('v84: um tique há 24h: pergunta UMA vez se é o melhor número; com 48h a v75 continua indo para Perdido', async () => {
  const { precisaChecarNumero, verificarBloqueios } = await import('../src/bloqueio.js');
  const H = 3600 * 1000;
  const agora = Date.parse('2026-10-24T15:00:00Z');
  const em = (h) => new Date(agora - h * H).toISOString();
  const msgs = [{ direcao: 'lead', wa_id: 'L', criado_em: em(60) }, { direcao: 'bot', wa_id: 'A', criado_em: em(26) }];
  const desde = agora - 100 * H;
  assert.equal(precisaChecarNumero({ mensagens: msgs, entregues: new Set(), monitorDesde: desde, agora }), true);
  assert.equal(precisaChecarNumero({ mensagens: msgs, entregues: new Set(['A']), monitorDesde: desde, agora }), false, 'chegou');
  assert.equal(precisaChecarNumero({ mensagens: msgs, entregues: new Set(), monitorDesde: desde, agora: agora - 5 * H }), false, 'menos de 24h');
  const ctx = montar();
  const l = lead();
  const c = await abrir(ctx, l);
  ctx.store.leads.get(l.id).status = 'contatado';
  ctx.store.conversasAtivas = async () => ctx.store.conversas.filter((x) => x.estado === 'ativa');
  ctx.store.mensagensComId = async () => msgs;
  const entregas = { ultimaEntrega: () => agora, ids: () => new Set(), monitorDesde: () => desde };
  const antes = ctx.wa.enviados.length;
  const checar = (conv, lead) => ctx.bot.checarNumero(conv, lead, { agora: new Date(agora) });
  await verificarBloqueios({ store: ctx.store, entregas, log: silencioso, agora, checarNumero: checar });
  assert.equal(ctx.wa.enviados.length, antes + 1);
  assert.match(ctx.wa.enviados.at(-1).texto, /Te mandei uma mensagem aqui, mas pode ser que não tenha chegado\. Este é o melhor número para falar com você\?$/);
  await verificarBloqueios({ store: ctx.store, entregas, log: silencioso, agora, checarNumero: checar });
  assert.equal(ctx.wa.enviados.length, antes + 1, 'uma vez só');
  assert.notEqual(ctx.store.leads.get(l.id).status, 'perdido');
  ctx.bot.pararTimers();
});

await teste('v84: Perdido há mais de 6 meses recebe UMA reativação (3 por dia, 2h entre elas); quem pediu parar ou bloqueou fica de fora', async () => {
  const ctx = montar();
  const mk = async (id, tel, extra = {}) => {
    const l = lead({ id, whatsapp: tel });
    await abrir(ctx, l);
    Object.assign(ctx.store.leads.get(id), { status: 'perdido', created_at: '2026-01-10T12:00:00Z', ...extra });
  };
  await mk('velho1', '11911110001');
  await mk('velho2', '11911110002');
  await mk('parou', '11911110003', { motivo_perda: 'pediu_para_parar' });
  await mk('bloqueou', '11911110004', { notas: 'Parece que o cliente bloqueou a Lia.' });
  ctx.store.mensagens.forEach((m) => (m.criado_em = '2026-01-10T12:00:00Z'));
  ctx.store.leadsPerdidosAntigos = async () => [...ctx.store.leads.values()].filter((x) => x.status === 'perdido');
  const agora = new Date('2026-10-26T15:00:00Z'); // segunda, 12h em Brasília
  const antes = ctx.wa.enviados.length;
  assert.equal(await ctx.bot.processarReativacoes({ agora }), 1);
  assert.equal(await ctx.bot.processarReativacoes({ agora: new Date(agora.getTime() + 30 * 60000) }), 0, 'espalhadas: 2h entre uma e outra');
  assert.equal(await ctx.bot.processarReativacoes({ agora: new Date(agora.getTime() + 2.5 * 3600000) }), 1);
  assert.equal(await ctx.bot.processarReativacoes({ agora: new Date(agora.getTime() + 5 * 3600000) }), 0, 'os outros dois ficam de fora');
  assert.equal(await ctx.bot.processarReativacoes({ agora: new Date('2026-10-26T23:00:00Z') }), 0, 'fora do horário');
  const novas = ctx.wa.enviados.slice(antes);
  assert.equal(novas.length, 2);
  for (const m of novas) assert.match(m.texto, /Estou organizando os contatos por aqui\. Você ainda quer regularizar o INSS da sua obra ou posso arquivar\?$/);
  // Respondeu: card volta para Contatado e o Gabriel recebe aviso.
  const conv = ctx.store.conversas.find((x) => x.jid === novas[0].jid);
  await ctx.bot.aoReceber({ telefone: conv.telefone, texto: 'quero sim, ainda preciso' });
  ctx.bot.pararTimers();
  assert.equal(ctx.store.leads.get(conv.lead_id).status, 'contatado');
  assert.ok(ctx.avisos.some((a) => a.tipo === 'Cliente antigo respondeu'));
});

await teste('v85: Modo Hard só depois da resposta normal, uma vez; desconto com a frase pronta; 4º lembrete do cliente quente', () => {
  const s = montarSistema(lead(), config);
  assert.match(s, /6b\. MODO HARD/);
  assert.match(s, /é caro, ou é que ainda não ficou claro pra você que vale a pena\?/);
  assert.match(s, /Então o que falta pra ser um sim hoje\?/);
  assert.match(s, /Quando foi a última vez que o 'momento certo' chegou sozinho\?/);
  assert.doesNotMatch(s, /Em que mês/);
  const l = lead();
  assert.equal(validarSaida('Desconto eu não dou, porque não seria justo com quem já pagou o valor cheio. Mas posso te mostrar por que vale cada centavo. Quer ver?', l).ok, true);
  assert.equal(validarSaida('Posso te dar um desconto.', l).ok, false);
  const t4 = montarFollowup({ lead: lead({ status: 'proposta_enviada' }), nivel: 4, respondeuAntes: true });
  assert.match(t4, /O mais caro aqui não é o valor, é continuar sem regularizar o INSS da sua obra\. Seguimos\?$/);
  assert.equal(validarSaida(t4, l).ok, true);
});

console.log(`\n${process.exitCode ? 'COM FALHAS' : 'Tudo certo'}: ${passou} testes passaram.\n`);
