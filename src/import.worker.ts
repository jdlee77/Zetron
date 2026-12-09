/// <reference lib="webworker" />
// Runs imports off the main thread when the browser allows a worker.

import { runImport, type ImportMessage, type ImportRequest } from './importer.ts';

self.onmessage = (ev: MessageEvent<ImportRequest>) => {
  void runImport(ev.data, (m: ImportMessage) => (self as unknown as Worker).postMessage(m));
};
