LUCRO CERTO BETBRA CONTROLADA — EXTENSÃO v1.7.72

Extensão independente para Lay em placares que já se tornaram matematicamente
impossíveis. Não compartilha autorização, aparelho, histórico ou configurações
com a Surebet Live.

REGRAS FIXAS

- jogo confirmado como ao vivo;
- placar presente, estável em duas leituras da BetBra e confirmado pela
  cronologia de gols da FotMob;
- segundo tempo, minuto confirmado entre 45 e 98;
- mercado Resultado Correto;
- placar-alvo já impossível pelo placar atual;
- odd Lay fresca entre 500 e 1000;
- a primeira ordem de cada evento/mercado usa como orçamento todo o saldo
  executável disponível naquele instante;
- a odd Lay é relida no book fresco imediatamente antes do POST; se a cotação
  sumiu ou saiu da faixa 500–1000, a ordem não é enviada, mas a stake não é
  reduzida pela liquidez visível;
- outras seleções do mesmo mercado Resultado Correto reutilizam esse orçamento
  de exposição, mesmo que o saldo executável já esteja zerado;
- outro evento ou outro mercado precisa iniciar com saldo executável próprio;
- comissão BetBra de 2,8%;
- keep-in-play desativado.

LIQUIDAÇÃO

- acompanha a oferta exata até confirmar o valor casado;
- se a BetBra retirar o evento encerrado e responder com corpo vazio, confirma
  o placar final e o encerramento na FotMob antes de contabilizar o lucro;
- evento anulado, abandonado ou adiado não é contabilizado como lucro;
- o painel mostra o placar final e o resultado líquido realizado.

CANCELAMENTO DO NÃO CORRESPONDIDO

- depois do POST, um GET procura a oferta própria pelo ID, evento, mercado,
  seleção e lado Lay;
- se a oferta continuar aberta, envia DELETE imediatamente para o saldo
  remaining;
- se houver casamento parcial, preserva o valor casado e cancela somente o
  restante;
- nunca cancela outra oferta da conta por aproximação;
- o cancelamento passa por nova autorização do ADM;
- resposta de cancelamento incerta permanece em conferência antes de concluir.

VELOCIDADE E CONFIRMAÇÃO

- ciclo nominal de 750 ms enquanto uma aba BetBra está aberta;
- antes do Lay, a BetBra é consultada duas vezes e a FotMob é consultada com
  ordem direta dos times e cronologia detalhada dos gols;
- o servidor devolve placares separados (betbraScore e fotmobScore); a extensão
  recusa se um faltar, se divergirem ou se o lado casa/visitante estiver invertido;
- imediatamente antes do POST, a extensão relê o inplay local da BetBra e só
  envia se esse placar coincidir com as duas APIs e tornar o alvo impossível;
- placar 1-1 nunca autoriza Lay 2-1; 1-2 invertido contra 2-1 também é recusado;
- os placares, a ordem casa/visitante e a soma dos gols por lado precisam ser
  idênticos, e as duas fontes precisam confirmar a janela;
- a odd, o mercado e a seleção são relidos no mesmo passo;
- depois da confirmação restam apenas o commit da autorização e o POST da Lay;
- qualquer divergência, placar ausente, minuto inválido ou odd fora da faixa
  bloqueia a entrada naquele ciclo.

CONTROLE REMOTO

- exige login no Tips3x3 no mesmo navegador para parear o aparelho;
- produto remoto: lucro-certo-betbra-live;
- aparelho novo nasce bloqueado e precisa ser liberado no ADM;
- Ativo permite novas entradas;
- Drenando bloqueia novas entradas e continua conferindo as pendentes;
- Bloqueado impede novas mutações;
- o servidor revalida a política imediatamente antes do POST;
- falha de rede ou autorização vencida fecha o fluxo sem enviar aposta.

RELATÓRIO

- o ADM possui áreas separadas Lucro Certo e Operações Lucro Certo;
- registra autorizado, enviado, aceito, confirmação desconhecida, casado,
  concluído e falha;
- o ganho da sessão só soma Lay realmente casado depois do encerramento;
- histórico local guarda os 150 detalhes mais recentes.
- o leitor de saldo aceita `R$ 1.895,90` e `1.895,90 R$`, mesmo quando o
  cabeçalho exibe o símbolo e o valor em elementos separados.

INSTALAÇÃO

1. Extraia o ZIP em uma pasta própria.
2. Abra chrome://extensions e ative o Modo do desenvolvedor.
3. Clique em Carregar sem compactação e selecione a pasta extraída.
4. Entre em https://tips3x3.com no mesmo navegador.
5. Abra a Exchange BetBra e aguarde o aparelho aparecer no ADM.
6. No ADM, ative o produto Lucro Certo e libere o aparelho reconhecido.

O botão da extensão injeta o painel na aba BetBra já aberta. Não é necessário
recarregar a página depois de instalar ou atualizar.
