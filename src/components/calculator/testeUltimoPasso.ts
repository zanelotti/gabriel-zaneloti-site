/**
 * TESTE do "Último passo" (v62, 01/12/2026, pedido do Marketing aprovado pelo Gabriel):
 *  - quadro verde "Seu resultado está pronto" com o valor da economia borrado;
 *  - "Grátis e sem compromisso. Você não paga nada adiantado." acima do botão;
 *  - no celular, o botão flutuante do WhatsApp some enquanto essa etapa está aberta.
 * Para VOLTAR ao jeito antigo: troque `true` por `false` abaixo (é a única mudança).
 */
export const TESTE_ULTIMO_PASSO = false; // teste encerrado em 07/12 (Marketing, aprovado pelo Gabriel): 50% enviaram o contato, contra uns 60% antes

/** Nome do teste nas gravações do Clarity (filtro "teste_ultimo_passo"). */
export const NOME_DO_TESTE = 'v62-valor-borrado';

/**
 * Número FALSO com o mesmo formato do valor real (ex.: R$ 12.345 vira "R$ 88.888"), para o valor de verdade
 * não aparecer no HTML: nem copiando, nem tirando o borrado pelo navegador dá para ler.
 */
export function valorDisfarcado(valor: number): string {
  const real = Math.round(valor).toLocaleString('pt-BR');
  return `R$ ${real.replace(/\d/g, '8')},00`;
}
