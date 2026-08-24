SUREBET MATCHBOOK — EXTENSÃO v1.7.67

Produto isolado da Matchbook. Não lê nem grava configurações de outras
extensões, filtros ou aplicativos Android.

Esta versão usa o modelo funcional estável: service worker
clássico, cliente Mexchange comprovado, painel flutuante dentro da Matchbook e
execução no frame real da exchange. Não utiliza popup.

O painel mostra o saldo executável, o alerta sonoro das operações e o histórico
das entradas, incluindo stake, lucro e situação de cada back do lote. O som toca
ao enviar uma entrada e ao casar o lote; pode ser ligado ou desligado no painel,
independente da execução automática. A operação usa por padrão fixo 100% da
banca pré-live e ROI líquido mínimo de 0,01%. A comissão é lida diretamente da
conta Matchbook autenticada, com 4,5% somente como fallback seguro. Esses
parâmetros não precisam ser editados nem salvos no painel.

A autenticação é validada pelo endpoint account/info dentro do frame oficial da
Matchbook. A extensão não extrai, grava, copia ou fabrica cookies de sessão.

Compatibilidade com outras extensões Matchbook Tips3x3:
- antes de recalcular saldo/book e enviar uma nova entrada, usa uma trava Web
  Locks compartilhada no frame oficial da Matchbook;
- somente uma extensão pode confirmar e enviar uma entrada nova por vez;
- se outra extensão estiver nesse trecho, esta aguarda o próximo ciclo e relê
  saldo, odds e liquidez antes de tentar;
- a trava não bloqueia a conferência nem a proteção de lotes já expostos.

O saldo usa os endpoints da MExchange e, quando eles não expõem a carteira,
lê o valor monetário visível no cabeçalho da Matchbook (por exemplo R$ 506,63).
O painel mantém somente o saldo, o seletor principal e as operações; a fonte da
leitura fica registrada internamente. Com a execução ligada, o cabeçalho é
relido no máximo a cada 6 segundos, só no topo da página — nunca em todo o DOM.
Com a execução desligada, essa leitura para. Depois de cada entrada e no fim de
cada ciclo, o saldo real é lido novamente; reservas locais usadas para evitar
gasto duplicado não são mais exibidas como se fossem o saldo do cabeçalho.

Com a execução ligada e uma aba Matchbook aberta, descoberta e leitura do book
funcionam separadamente. O catálogo é atualizado a cada 30 segundos, só com
jogos entre 10 minutos e 72 horas à frente, sem profundidade de preços. O feed
in-play é relido a cada 12 segundos. Todo evento pré-live elegível recebe primeiro
uma amostra L1, inclusive quando ainda não tem liquidez ou surebet. Depois dessa
amostra, a fila deixa de ser ordenada por data ou pela soma bruta da liquidez.

A capacidade executável é calculada por
`min(liquidez L1 da perna × odd da perna) × soma(1/odd)`; portanto, a perna
limitante determina o tamanho máximo que as três pernas conseguem fechar com o
mesmo retorno. O motor combina essa capacidade com a distância até o ROI mínimo.
Oportunidades e mercados executáveis a até 1 ponto percentual do ROI de entrada vão
para a fila rápida, com releituras de 100 a 250 ms. Mercado L1 executável, mas com
odds ainda distantes, fica na fila média de 2 segundos. Mercado com uma perna rasa
fica na fila lenta de 12 segundos. Nenhum é excluído: qualquer amostra melhor promove
o evento no próprio ciclo. Duas vagas da fila rápida ficam reservadas aos mercados
mais atrasados e a primeira amostra usa vagas separadas, em lotes de até seis por
segundo, evitando starvation e rajadas da API. Uma leitura sem cotação também é
registrada como amostra lenta para não prender o evento indefinidamente na fila de
novos. Erro HTTP/rede transitório continua marcado como lento, porém ganha nova
tentativa em 2 segundos em vez de ficar oculto durante os 12 segundos completos.

A triagem usa profundidade 1. A confirmação imediatamente anterior à ordem lê
somente as duas primeiras camadas do mercado exato: a entrada é calculada e enviada
exclusivamente na odd e liquidez da primeira camada; a segunda camada fica reservada
ao motor de defesa/correção. Não há leitura de dez camadas neste fluxo. O intervalo
real também inclui o tempo de resposta da Matchbook.

Mercados:
- Match Odds
- Somente pré-live; os 10 minutos finais (inclusive a borda de 10:00) ficam bloqueados
- Jogos iniciados/ao vivo, inclusive no intervalo, são ignorados

Proteção de lote parcial:
- os dez minutos finais continuam bloqueados para NOVAS surebets;
- nos cinco minutos finais, se uma entrada existente já tiver qualquer valor
  casado, a extensão força as pernas Back restantes na liquidez visível antes do
  início, mesmo que o lote passe a ter prejuízo;
- todas as pernas restantes são atualizadas juntas pelo PUT oficial da
  Matchbook, usando somente o valor `remaining` de cada oferta;
- a proteção conserva a stake restante já autorizada: não aumenta a aposta e
  nunca cria uma oferta substituta por POST;
- o prejuízo forçado só é aceito quando a projeção com todas as pernas restantes
  casadas melhora o pior resultado da exposição atual; se piorar, é bloqueado;
- lote parcial, resposta incerta ou liquidez incompleta continuam bloqueados até
  um novo GET da exchange confirmar o casamento; uma mutação de resposta incerta
  não é repetida automaticamente;
- o painel passa a mostrar o prejuízo projetado nesta atualização e depois o resultado
  confirmado pelas três ofertas.
- o extrato só recebe lucro/prejuízo realizado depois que o GET confirmar os três
  backs e cada lote usa um identificador próprio, sem misturar entradas repetidas.
- se o painel estiver indisponível, o relatório final fica numa fila local e é
  reenviado com o mesmo identificador, sem duplicar a operação.

Fluxo:
- pagina futebol aberto na janela de 10 minutos a 72 horas; para quando a página
  já passou do horizonte;
- dá uma primeira amostra L1 a cada mercado elegível antes de classificá-lo;
- mesmo com backlog de primeira amostra, reserva até 3 vagas para medium/slow;
- na fila rápida pede duas camadas e reutiliza esse book na confirmação se tiver
  menos de 1,5 s;
- prioriza a capacidade da perna limitante e a proximidade de surebet, nunca a
  soma bruta das três disponibilidades;
- mantém mercado executável e distante na fila média de 2 segundos;
- rebaixa somente a perna rasa para 12 segundos sem excluir o evento e promove
  novamente assim que uma nova amostra ficar executável/próxima do ROI mínimo;
- repete erro transitório da leitura em 2 segundos, sem tratá-lo novamente como evento novo;
- reinicia a busca após cada ciclo completo enquanto uma aba Matchbook estiver aberta;
- após erro de rede ou sessão, tenta novamente em 5 segundos;
- usa alarme de 30 segundos como recuperação do service worker;
- revalida horário, status, odds e liquidez imediatamente antes da ordem;
- calcula as três stakes complementares do Match Odds;
- soma somente a liquidez disponível na melhor odd de cada seleção;
- dimensiona e envia uma única oferta por seleção na primeira camada, sem usar a
  segunda camada para aumentar a entrada;
- usa só 85% da liquidez L1 visível e relê o book imediatamente antes de montar
  o lote, para não sentar a perna inteira numa ponta que já foi tomada;
- reduz todas as stakes do lote na mesma proporção quando a primeira camada ainda
  for menor que a banca configurada;
- não exige R$ 500 de liquidez por cotação;
- mantém um único lote por evento/mercado enquanto aguarda confirmação, mesmo
  quando a odd muda;
- após 3 backs casados, aguarda uma atualização real do book para não reutilizar
  o mesmo retrato atrasado da liquidez;
- antes dos cinco minutos finais, uma odd que corre só é atualizada se o lote
  completo continuar com ROI líquido mínimo de 0,01%; dentro dos cinco minutos
  finais, uma exposição já casada ganha prioridade e é protegida mesmo com perda;
- a correção relê somente duas camadas e pode usar a segunda como defesa quando a
  primeira não comporta a perna restante; nunca percorre dez camadas;
- a proteção reutiliza o snapshot de ofertas/in-play do ciclo quando ele tem
  menos de 2 s; depois de um PUT o snapshot é invalidado;
- quando a odd já torna o lote negativo antes dessa janela, o painel informa o
  prejuízo projetado e que está aguardando os cinco minutos finais;
- lotes parciais ou sem confirmação não expiram nem liberam entrada duplicada;
- não notifica candidatos: só entrada enviada e lote totalmente casado.

Instalação:
1. Abra chrome://extensions.
2. Ative o Modo do desenvolvedor.
3. Clique em "Carregar sem compactação" e selecione esta pasta.
4. Entre no painel Tips3x3 e abra a Exchange Matchbook em
   https://mexchange.matchbook.bet.br no mesmo navegador.
5. Recarregue a aba Matchbook após instalar. O painel operacional aparece
   dentro da página e os controles são aplicados automaticamente quando alterados.
6. Deixe uma aba Matchbook aberta para a busca contínua.
