// Modelo funcional estável: service worker clássico, cliente
// Mexchange compartilhado e executor no contexto real da exchange.
importScripts("content/mexchange.js", "config.js", "worker.js");
self.installSurebetWorker(self.SUREBET_MATCHBOOK_CONFIG);
