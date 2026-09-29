import {readPhotoGps} from './photo-gps.js';
self.onmessage = async (event: MessageEvent<File>) => {
  try { self.postMessage({coordinate: await readPhotoGps(event.data)}); }
  catch (error) { self.postMessage({error: error instanceof Error ? error.message : 'Photo GPS could not be read'}); }
};
