SUREBET TICKLAY — EXTENSÃO v2.0.17

Adaptação para https://ticklay.com. Catálogo, cotação e liquidez vêm somente
de https://exchange-api.ticklay.com/api. A extensão não lê eventos, books nem
odds no site ticklay.com nem no DOM. O POST da ordem continua em
https://ticklay.com/api/ticklay/offers, na aba logada, com os cookies da
sessão mantidos pelo próprio site. Não deve ser instalada junto com outra
variante Ticklay na mesma aba.

Variante isolada da Surebet Matchbook padrão e das demais extensões Tips3x3.
Não lê nem grava configurações de outras extensões, filtros ou aplicativos.
As regras estratégicas são: lucro e ROI líquidos estritamente acima de 0%,
depois da comissão, e uso do maior lote equalizado que caiba simultaneamente no
saldo executável e na liquidez L1 integral das três seleções. O piso de liquidez
é 1 USD. Valor antigo de modo teste no storage é ignorado.

Esta versão usa service worker, cliente Mexchange e painel flutuante dentro do
Ticklay. Quando uma oportunidade passa o filtro, o service worker envia a ordem
com POST em /offers, na mesma chamada que o site usa para apostar. A ordem só
conta como enviada se a exchange responder submitted ou matched com id. Não
digita valores no betslip e não utiliza popup.

O painel mostra saldo executável, execução automática, alerta sonoro e histórico
das operações. O contador é acumulativo; os 150 registros detalhados mais recentes
ficam retidos e até 30 cartões são exibidos. Cada operação informa stake, resultado
projetado/confirmado e o estado das três pernas Back originais, sem exibir a numeração
interna do lote. Lucro, valor e percentual realizado aparecem em âmbar (#f5b942); prejuízo,
valor e percentual aparecem em vermelho. Abaixo de cada evento aparecem competição,
data, horário e tempo restante para o início; registros antigos sem horário são
identificados sem fabricar uma data. As pernas casadas aparecem em âmbar. O som
pode ser ligado ou desligado sem alterar a execução. Desligar “execução automática” impede novos POST, PUT e
DELETE; a leitura por GET continua apenas para confirmar mutações já enviadas.
Na primeira atualização, o total parte dos registros que a versão anterior ainda
mantinha; operações antigas já descartadas pelo limite de 150 não são recuperáveis.

Aviso de jogo responsável:
- monitora a página Ticklay e seus frames para reconhecer o modal específico;
- confirma somente quando coexistem “Alerta de Jogo Responsável”, o texto
  “Tempo gasto após o último login”, a duração e os dois controles esperados;
- clica exclusivamente em “CONTINUAR JOGANDO”;
- nunca clica em “SAIR AGORA”, “Continuar”, “OK” ou confirmações de aposta.

Parâmetros fixos:
- 100% da banca executável pré-live;
- ROI líquido estritamente acima de 0%, já descontada a comissão da conta;
- maior lote de retorno equalizado que a banca e as três L1 comportarem;
- nenhuma seleção recebe redutor de 70%, 35% ou tratamento especial por possuir
  a menor liquidez bruta;
- todas as leituras de entrada usam exclusivamente a melhor odd (L1), sem consultar
  níveis inferiores do book;
- stake mínima aceita pela exchange: USD 1,00;
- somente Match Odds pré-live;
- somente jogos com início nas próximas 48 horas;
- novas entradas bloqueadas quando faltarem dois minutos ou menos para o jogo.

Linha do tempo operacional:
- antes de T-2, continua buscando e pode enviar novas oportunidades;
- de T-2 até T-1, não inicia novos lotes e mantém as pernas pendentes nas odds
  originais, sem PUT por queda de preço;
- em T-1, cancela lotes 0/3 e força o fechamento das pernas ainda abertas ou
  parciais de lotes com exposição 1/3, 2/3 ou parcial;
- assim que as três pernas originais ficam integralmente casadas, o lote é
  concluído e removido de pendentes, independentemente do tempo até o jogo;
- lotes urgentes e expostos têm prioridade na reconciliação e na proteção.

A conta Ticklay autenticada ainda é consultada para validar a sessão, mas a taxa
operacional desta adaptação é fixa em 2%. A comissão informada pela conta não
substitui essa configuração durante a pesquisa ou execução. A sessão
same-origin permanece no navegador; a extensão não extrai nem grava cookies.

Compatibilidade com a Surebet Matchbook padrão:
- as duas versões usam a mesma trava Web Locks no frame oficial;
- somente uma extensão pode confirmar saldo/book e iniciar um novo POST por vez;
- após esperar a trava, esta versão relê configuração, saldo, odd e liquidez;
- a trava não interrompe a conferência nem a proteção de lotes já expostos.

Não deixe a execução automática desta variante e da Surebet Matchbook padrão
ligadas ao mesmo tempo. A trava impede envios simultâneos, mas não deduplica a
mesma oportunidade entre duas extensões independentes.

Saldo:
- primeiro tenta ler o valor monetário visível no cabeçalho, aceitando USD antes
  ou depois do número;
- usa os endpoints da Mexchange como alternativas;
- com execução ligada, atualiza o cabeçalho no máximo a cada seis segundos;
- depois de uma entrada e ao final do ciclo, busca novamente o saldo real;
- reservas locais evitam gasto duplicado, mas não são exibidas como saldo.

Descoberta e triagem do catálogo:
- pagina somente o catálogo de futebol com início entre T-2 e agora + 48 horas;
- envia os filtros `after` e `before` no formato epoch em segundos exigido pela
  API Matchbook e não faz fallback para um catálogo sem limite de horário;
- a cada 2,5 segundos relê o catálogo paginado da exchange-api, que já traz a
  L1 de Match Odds, e avalia todos os jogos elegíveis nesse L1;
- só os jogos com ROI líquido estritamente acima de 0% e pelo menos USD 1,00
  em cada L1 seguem para a leitura de detalhe por marketIds, no máximo 18 por
  ciclo, ordenados pelo ROI;
- catálogo com mais de 10 segundos não dispara leitura de detalhe;
- in-play continua sendo atualizado a cada 12 segundos;
- HTTP 429 espera o Retry-After quando a exchange informa, senão usa backoff;
- enquanto houver 429, a leitura cai para 2 books simultâneos e o ciclo espera
  pelo menos 2 segundos; o ritmo normal volta quando o 429 para;
- o painel mostra books triados, falhos, http429, detalhe e confirmações do
  ciclo, e o sucesso não apaga esse diagnóstico.

Dimensionamento da entrada:
- usa L1 na descoberta inicial, no preço, na stake, no payload e na proteção;
- não consulta nem usa níveis inferiores na confirmação ou no cálculo da ordem;
- calcula a capacidade proporcional de Casa, Empate e Fora e usa o menor teto
  entre essas três capacidades e o saldo executável;
- calcula as três stakes para o mesmo retorno, usando até 100% da própria L1 de
  qualquer seleção quando ela for a limitante proporcional;
- nunca envia uma stake acima da L1 disponível da respectiva seleção;
- envia uma única oferta Back por seleção, sempre na melhor odd visível;
- trunca orçamento e stakes em centavos e recalcula lucro líquido após comissão;
- limita o lote pela banca quando ela for menor que a capacidade conjunta das L1;
- considera sequência o mesmo evento, mercado, tipo e linha: os GETs de segurança
  não avançam o contador; uma reserva abortada comprovadamente antes do POST é
  devolvida, enquanto envio aceito ou de confirmação incerta mantém a sequência;
- cria uma assinatura em centavos para entradas consecutivas no mesmo mercado:
  a primeira entrada mantém o cálculo e cada entrada posterior redistribui centavos
  entre as três seleções sem reduzir o total do lote; se houver colisão, tenta outra
  combinação, sempre sem exceder saldo ou L1 e preservando lucro líquido positivo;
- recalcula cada nova entrada pela banca e liquidez atuais, permitindo que ela seja
  maior ou menor que a anterior sem usar a menor stake histórica como teto;
- persiste as stakes já usadas por runner e recusa qualquer assinatura repetida,
  sempre recalculando lucro e ROI após a redução em centavos;
- se nenhuma redistribuição exclusiva preservar o lote máximo, a L1, a stake mínima
  de USD 1,00 e o lucro líquido positivo, o novo lote é recusado em vez de reduzir
  o total ou repetir valores;
- não exige um valor fixo de USD 500 por cotação.

Trecho crítico antes do POST:
- o cálculo reutiliza a leitura de detalhe do ciclo enquanto ela tiver no
  máximo 1,25 s; fora dessa janela, ou após cancelamento, relê o mercado;
- saldo e confirmação do cálculo são buscados em paralelo;
- mantém o mesmo tab/frame que adquiriu a trava compartilhada;
- grava a intenção do lote antes da mutação monetária;
- uma reserva comprovadamente abortada antes do POST devolve seu número e seus
  centavos; envio aceito ou de resultado incerto nunca é devolvido;
- storage, trava, ofertas de lotes anteriores e o WAL rodam antes do GET final;
- o caminho de envio é um GET novo do mercado exato, validação de odd e L1, e
  o POST, sem outra leitura pesada no meio;
- a idade do envio conta a partir do início desse GET; acima de 1,25 s aborta
  sem POST;
- a conferência final consulta o mercado exato com profundidade 1 na API
  pública e não relê o site;
- valida as mesmas odds e cobertura integral da stake em cada uma das três L1;
- também confirma execução ligada, pré-live pelo evento fresco e posse da trava;
- se o evento fresco estiver ao vivo ou fora da janela pré-live, a mutação é
  abortada;
- um lote pendente nas mesmas odds impede outro POST até a confirmação exata;
  uma combinação realmente nova de odds continua elegível.

Confirmação e prevenção de duplicidade:
- as três pernas saem em POSTs paralelos, cada uma com o próprio
  x-ticklay-intent; o site aceita uma ordem por POST;
- se todas forem recusadas de forma definitiva, o lote é descartado; se alguma
  recusa for incerta, o lote fica em conferência;
- se só parte das pernas for aceita e a recusa for definitiva, as ofertas
  aceitas são canceladas na hora e o lote fica em exposure-needs-action; o que
  já tiver casado segue para a proteção;
- se a recusa parcial for incerta, as aceitas não são canceladas e o lote fica
  em confirmation-unknown;
- após o POST, inicia reconciliação em cerca de 200 ms e repete a cada 500 ms;
- consulta ofertas até localizar os IDs exatos do lote;
- cada POST inclui um customer-ref único para correlação quando a implantação da
  API o aceitar e devolver;
- resposta sem IDs nunca é associada apenas pela posição do array;
- uma resposta de rede incerta não causa repetição automática da mutação;
- cada lote é isolado por ID, customer-ref e IDs das próprias ofertas;
- na primeira correlação em que o GET omite customer-ref, exige a assinatura
  exata de odd e stake; depois do vínculo seguro, preserva o offerId durante PUT;
- trata offerId como identidade primária e betId como alias, inclusive quando
  aparecem em páginas ou respostas diferentes;
- um betId reaproveitado nunca substitui um offerId primário diferente; essa
  remigração só é aceita quando o GET atual devolve o customer-ref do lote;
- quando só há betId, lê todas as páginas de ofertas antes de decidir, pois esse
  alias pode se repetir e a primeira ocorrência não prova a identidade;
- se um alias puder pertencer a uma oferta já autenticada de outro lote, mantém
  o novo vínculo em quarentena até aparecer customer-ref ou prova exclusiva;
- a resposta do POST só anexa um ID quando runner, lado, odd e stake identificam
  um único candidato (ou quando o customer-ref próprio é devolvido);
- qualquer lote sem prova exclusiva permanece pendente e nunca conclui por total
  agregado; em conflito, também não envia POST, PUT ou DELETE até surgir
  identidade segura;
- snapshots legados marcados como casados também não concluem sem oferta exata
  ou base de fills previamente congelada a partir das três ofertas próprias;
- imediatamente antes do WAL/POST, relê do storage os lotes do mesmo mercado e
  consulta por GET as ofertas originais deles, sem usar o snapshot do ciclo;
- se a oferta exata estiver ausente, aberta, editada, parcial ou com mutação ainda
  sem confirmação, um novo lote nas mesmas odds é bloqueado;
- POST, PUT e DELETE passam por uma fila exclusiva e usam write-ahead log;
- PUT e DELETE de proteção têm prioridade sobre novos POSTs ainda enfileirados;
- na reconciliação, lotes urgentes e com exposição são processados antes dos
  lotes não expostos e fora da janela final;
- a remoção do lote e o registro do efeito final são gravados atomicamente;
- relatórios pendentes ficam em outbox local e usam o mesmo identificador.

Entradas consecutivas no mesmo mercado:
- o cálculo reutiliza a leitura de detalhe do ciclo só enquanto ela couber em
  1,25 s; depois disso relê o mercado;
- toda entrada, inclusive a primeira, faz um GET L1 final daquele mercado na
  API pública imediatamente antes do POST;
- havendo lote anterior no mesmo mercado, relê suas três ofertas originais por IDs
  exatos antes de permitir a nova entrada;
- a mesma combinação de odds não é enviada enquanto qualquer lote anterior estiver
  0/3, 1/3, 2/3, parcial ou sem confirmação;
- as mesmas odds só ficam livres quando o GET provar 3/3 integralmente casado ou
  as três ofertas canceladas sem exposição; odds realmente diferentes continuam
  elegíveis se saldo, ROI, L1, horário e pré-live também forem válidos;
- a reconciliação roda em ciclo separado; proteções com exposição recebem apenas
  prioridade transitória na fila de mutações, sem trava persistente de novas entradas;
- a trava compartilhada e a fila de mutações apenas serializam o instante de cada
  POST/PUT/DELETE para evitar corrida técnica; a releitura decide se o lote pode sair;
- qualquer falha no GET ou mudança de revisão durante a releitura fecha o gate e
  aborta o POST; o próximo ciclo começa com novas leituras.

Proteção de lotes pendentes:
- antes de T-1, um lote 0/3 pode ser cancelado por DELETE assim que o triângulo
  L1 deixar de ser surebet, sem aceitar preço pior;
- ao entrar em T-1, cancela também qualquer lote 0/3 ainda aberto, mesmo que o
  triângulo continue sendo surebet;
- cancela as ofertas em uma chamada bulk com `offer-ids` na query, como exige a
  API Matchbook, mantendo DELETE individual apenas como fallback confirmado;
- antes de T-1, nenhuma queda de preço aciona PUT: as ofertas abertas ou parciais
  permanecem nas odds originais aguardando casamento;
- somente no minuto final, as pernas restantes de lotes 1/3, 2/3 ou parcialmente
  casados podem ser forçadas, desde que isso melhore o pior resultado da posição,
  ainda que o lote total passe a ter prejuízo;
- PUT nunca aumenta stake e usa somente o remaining confirmado da oferta;
- o PUT envia apenas id, odd/stake atual e odd/stake nova, no contrato usado
  pelo cliente oficial Matchbook;
- antes de PUT ou DELETE, faz um GET final e recusa estado/odd/stake divergentes;
- todo PUT, inclusive com resposta 2xx, permanece em acompanhamento até um GET
  confirmar os valores aplicados ou provar que a oferta antiga casou nesse meio-tempo;
  um GET ainda inconclusivo após 15 segundos exige conferência manual e não libera
  outra tentativa que poderia duplicar ou inverter a alteração anterior;
- a proteção continua limitada à L1 e nunca cria uma oferta substituta por POST.

Conclusão 3/3 e migração:
- quando o GET confirma as três ofertas próprias integralmente casadas, atualiza
  a economia pelos fills reais, registra histórico/relatório e encerra o lote já
  no mesmo ciclo;
- reconhece os fills do formato oficial `matched-bets`, inclusive stake e odd
  média ponderada, sem usar esses acumulados para esconder saldo pendente;
- preserva a regra segura da v2.0.2: quando `remaining` é fornecido, USD 0,01 ou
  mais prevalece sobre o texto `status: matched` e mantém a oferta aberta/parcial;
  nesse caso, somente valor abaixo de USD 0,01 permite considerá-la integralmente casada;
- para ofertas exatas, somente o estado `matched` conclui uma perna; `open`,
  `partial`, `cancelled` ou oferta ausente continuam pendentes mesmo que um total
  acumulado antigo seja igual à stake;
- preserva o acumulado quando uma perna casa em etapas e o GET seguinte expõe
  apenas o último fragmento, sem reduzir a stake nem substituir a odd média;
- após o 3/3, não existe revisão/equalização posterior nem criação de Back/Lay corretivo;
- somente lotes com alguma perna original ainda por casar aparecem como pendentes;
- valores positivos ou negativos de lotes incompletos aparecem no painel como
  projetados, evitando confundi-los com um resultado 3/3 confirmado;
- ao atualizar da v2.0.4, um ajuste corretivo que já tenha sido enviado é tratado
  apenas como limpeza legada: cancela o restante por DELETE e aguarda confirmação
  por GET sem repetir DELETE aceito nem presumir fill quando a oferta some da
  consulta. Essa migração nunca cria novo POST nem executa PUT no ajuste antigo.

Instalação:
1. Antes de atualizar, desligue a execução automática anterior e confirme que
   não há lote antigo pendente.
2. Para preservar o storage e a sequência, substitua os arquivos dentro da mesma
   pasta que já está carregada e clique em Recarregar. Se carregar esta pasta como
   nova extensão, desative/remova a versão anterior.
3. Abra chrome://extensions.
4. Ative o Modo do desenvolvedor.
5. Em uma instalação nova, clique em "Carregar sem compactação" e selecione a
   pasta surebet-ticklay, que contém manifest.json diretamente na raiz.
6. Entre no Ticklay em https://ticklay.com no mesmo navegador.
7. Recarregue a aba após instalar a extensão.
8. Mantenha uma aba Ticklay aberta para a busca contínua e para que os marcos
   T-2 e T-1 sejam executados com maior precisão.

Antes de usar dinheiro real, faça uma validação controlada com banca e stake
pequenas. Confirme no histórico do Ticklay que as ofertas e os IDs retornam como
esperado nessa implantação.
