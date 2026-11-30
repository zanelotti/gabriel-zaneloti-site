/**
 * Boas-vindas do PARCEIRO no WhatsApp (pedido do Gabriel, 30/11): quem se cadastra em /parceiros.html recebe da Lia
 * o link exclusivo e a mensagem pronta para mandar aos clientes (a mesma da tela de cadastro e do e-mail).
 * O parceiro NÃO vira conversa da Lia: se ele responder, é número novo fora do site e fica com o Gabriel.
 */
const SITE = 'https://www.gabrielzaneloti.com.br';

export function linkDoParceiro(codigo) {
  return `${SITE}/?ref=${codigo}`;
}

/** Mesmo texto de src/parceiros/Parceiros.tsx e api/notify-parceiro.js. */
export function mensagemParaCliente(link) {
  return `Oi! Conheço um especialista em regularização e redução de INSS de obra, o Gabriel Zaneloti. Faça uma simulação gratuita da sua obra por este link e veja quanto dá para economizar: ${link}`;
}

function primeiroNome(nome) {
  const p = String(nome ?? '').trim().split(/\s+/)[0] || '';
  return p ? p.charAt(0).toUpperCase() + p.slice(1).toLowerCase() : '';
}

/** As mensagens, em ordem. A mensagem pronta vai SOZINHA, para o parceiro só encaminhar. */
export function mensagensDoParceiro({ nome, codigo, assistente = 'Lia' }) {
  const link = linkDoParceiro(codigo);
  const oi = primeiroNome(nome) ? `Oi, ${primeiroNome(nome)}!` : 'Oi!';
  return [
    `${oi} Aqui é a ${assistente}, assistente do Gabriel Zaneloti. Obrigada por se cadastrar como parceiro. Este é o seu link exclusivo: ${link}`,
    'Toda simulação feita por esse link fica registrada como indicação sua, e o Gabriel cuida de todo o atendimento. Quando o cliente pagar o Gabriel, você recebe 20% do valor pago.',
    'Aqui embaixo vai a mensagem pronta para os seus clientes. É só encaminhar:',
    mensagemParaCliente(link),
    'O Gabriel vai te chamar por aqui para enviar o contrato de parceria.',
  ];
}
