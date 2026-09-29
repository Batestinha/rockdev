import PhotoGpsWorker from './photo-gps-worker.ts?worker&inline';

export function extractPhotoGps(file: File): Promise<[number, number] | undefined> {
  return new Promise((resolve, reject) => {
    // Bundle the worker with the precached application. Offline Firefox cannot
    // reliably fetch a new worker script through its service worker.
    const worker = new PhotoGpsWorker();
    const finish = () => { clearTimeout(timer); worker.terminate(); };
    const timer = setTimeout(() => { finish(); reject(Error('Photo metadata took too long to read')); }, 10000);
    worker.onerror = () => { finish(); reject(Error('Photo GPS could not be read')); };
    worker.onmessage = (event: MessageEvent<{coordinate?: [number, number]; error?: string}>) => {
      finish(); if (event.data.error) reject(Error(event.data.error)); else resolve(event.data.coordinate);
    };
    worker.postMessage(file);
  });
}
