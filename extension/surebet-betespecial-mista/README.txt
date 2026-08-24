SUREBET BETESPECIAL MISTA — v1.9.9

ENTRADAS
- Match Odds com três seleções Back.
- Pré-live: abre a busca aos 20:00 e encerra novas entradas em 05:00 antes do início.
- Intervalo: novas entradas somente quando o feed confirma a pausa do intervalo e o mercado está aberto.
- Comissão BetEspecial 4,5%; ROI líquido mínimo 0,05%.
- A entrada usa exclusivamente 85% da liquidez visível da primeira camada; a
  segunda camada é reservada à proteção. L1 útil abaixo de R$ 1,00 é recusada.
- Percentual da banca configurável de 1% a 100%.
- Alerta sonoro ao enviar a entrada e ao casar o lote; pode ser desligado no painel.

DESCOBERTA E FILA QUENTE
- o catálogo pré-live é atualizado separadamente a cada 30 segundos, ordenado
  pelo início e recortado entre 25:00 e 05:01; a paginação para após esse limite
  somente quando a ordenação recebida da API foi validada;
- a margem de 25:00 a 20:01 fica apenas em memória. O book L1 pré-live só é
  relido quando a entrada já está autorizada, entre 20:00 e 05:01;
- jogos já iniciados são descobertos pelo feed in-play. O intervalo confirmado
  tem prioridade absoluta e os minutos 40 a 55 podem aquecer a leitura por ID;
- somente a fila monitorada relê odds e liquidez diretamente no endpoint do evento;
- com fila quente, o próximo ciclo ocorre em até 250 ms; ao detectar uma
  oportunidade, cai para 100 ms;
- até 18 eventos são lidos por rodada; eventos aptos a entrar têm prioridade
  absoluta e a rotação é aplicada dentro da mesma classe ou no aquecimento;
- a entrada continua usando apenas a primeira camada e mantém todas as
  confirmações imediatamente antes do POST.

PROTEÇÃO INDEPENDENTE
- O scanner e o motor de correção são ciclos separados.
- A proteção lê somente as duas primeiras camadas atuais. A L2 serve como limite de defesa e nunca aumenta a entrada inicial.
- Lote pré-live: correção segura antes de 04:00; a partir de 04:00 aceita a saída que melhorar a pior exposição, inclusive com prejuízo.
- Lote do intervalo: qualquer casamento ativa proteção e equalização imediatamente quando a odd corre.
- Mercado suspenso não recebe mutação. Na reabertura, book, ofertas e exposição são lidos novamente.
- Resposta incerta de POST/PUT não é repetida sem GET conclusivo.
- Enquanto este aparelho possui lote pendente, ele não abre nova entrada. Outros aparelhos não são bloqueados.

CONTROLE TIPS3X3
- O lease envia um hash do worker/control/config. O ADM alerta hash divergente, versão sem assinatura e aparelho online que nunca pediu lote.
- O servidor recusa entrada fora da janela oficial (pré-live 20:00–05:00 ou intervalo).
- O aparelho precisa estar liberado no produto Surebet BetEspecial Mista do ADM.
- Ativo permite entrada e proteção; Drenar bloqueia entradas novas e mantém a proteção; Bloqueado não permite mutações.
- A extensão exige login Tips3x3 no primeiro pareamento, mas não consome saldo/crédito Tips3x3.
- O saldo executável da BetEspecial continua necessário para calcular e enviar as stakes.
- A leitura do cabeçalho aceita R$ antes ou depois do número, com ou sem
  milhar (R$ 1.848,80, 1.848,80 R$ e 2024,38 R$).
- Com a execução ligada, o cabeçalho é relido no máximo a cada 6 segundos, só
  no topo da página — nunca em todo o DOM. Com a execução desligada, essa leitura para.
- Nenhum segredo de administrador é incluído no pacote; somente endpoints públicos de controle e o identificador do produto ficam visíveis.

INSTALAÇÃO
1. Extraia o ZIP em uma pasta permanente.
2. Abra chrome://extensions e ative o Modo do desenvolvedor.
3. Clique em Carregar sem compactação e selecione a pasta extraída.
4. Entre no Tips3x3 e na BetEspecial no mesmo navegador.
5. Libere o aparelho no ADM e ligue Execução automática.

Nenhuma automação garante casamento durante suspensão, falta de liquidez ou indisponibilidade da exchange. Nessas situações o lote permanece bloqueado e a proteção aguarda evidência segura.
