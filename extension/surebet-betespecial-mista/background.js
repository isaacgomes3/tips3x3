// Modelo funcional estável: service worker clássico, cliente
// Mexchange compartilhado e executor no contexto real da exchange.
importScripts("content/mexchange.js", "config.js", "control.js", "worker.js");
self.installSurebetWorker(self.SUREBET_BETESPECIAL_MIXED_CONFIG);
