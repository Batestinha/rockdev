/** Fixed, credential-free dependency facts; never retain a response body or URL. */
export class DgtServiceError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  constructor(readonly service: 'platform'|'identity'|'rockdev', failure: number|'transport'|'timeout'|'invalid_response') {
    const detail=typeof failure==='number'?`http_${failure}`:failure;
    super(`DGT ${service} dependency ${detail}`);
    this.code=`dependency_${service}_${detail}`;
    this.retryable=typeof failure==='number'
      ? [408,425,429,500,502,503,504].includes(failure) : failure!=='invalid_response';
  }
}

/** The terminal event is durable, but the process must not report success. */
export class DgtTerminalError extends Error {
  constructor(readonly code:string) { super('DGT acquisition stopped'); }
}

export async function serviceFetch(service:DgtServiceError['service'],url:string,init:RequestInit):Promise<Response> {
  try { return await fetch(url,init); }
  catch(error) {
    throw new DgtServiceError(service,error instanceof Error&&['TimeoutError','AbortError'].includes(error.name)
      ? 'timeout':'transport');
  }
}
