export interface SqlLike {
  exec(query: string, ...bindings: any[]): { toArray(): any[] };
}

export interface BlobMeta {
  /** Absolute expiry in milliseconds; the object counts as gone from then on. */
  expires: number;
  burn: boolean;
}

export interface StoredBlob extends BlobMeta {
  body: ReadableStream<Uint8Array>;
  size: number;
  uploaded: number;
}

export interface BlobStore {
  put(id: string, body: ReadableStream<Uint8Array>, size: number, meta: BlobMeta): Promise<void>;
  /** `pastExpiry` also finds an expired object that has not been swept yet, where the store can tell. */
  get(id: string, pastExpiry?: boolean): Promise<StoredBlob | null>;
  delete(id: string): Promise<void>;
  beginMultipart(id: string, parts: number, meta: BlobMeta): Promise<void>;
  putPart(id: string, index: number, body: ReadableStream<Uint8Array>, size: number): Promise<void>;
  completeMultipart(id: string): Promise<void>;
}

export interface UploadLimits {
  monthlyBytes: number;
  monthlyUploads: number;
  dailyBytes: number;
  dailyBytesPerClient: number;
  maxFileBytes: number;
}

export interface PendingUpload {
  id: string;
  /** Written by the client through a presigned URL instead of by this server. */
  direct: boolean;
  size: number;
  burn: boolean;
  /** From then on nothing can be written under this reservation any more. */
  closes: number;
  /** The object is gone by then at the latest. */
  expires: number;
}

export type BudgetCommand =
  | { op: 'rate'; key: string; network: string; limit: number; globalLimit: number; ceiling: number }
  | { op: 'relay'; client: string; bytes: number; browser: boolean; pass: string | null; dailyCap: number }
  /** `at` is when the charge was made. Only for a charge this request made itself, and only once. */
  | { op: 'relay-refund'; client: string; bytes: number; at: number }
  | { op: 'salt' }
  /** `passes`: whether clients can earn a pass on this instance. */
  | ({ op: 'reserve'; client: string; network: string; bytes: number; browser: boolean; pass: string | null; passes: boolean; limits: UploadLimits } & PendingUpload)
  | { op: 'due' }
  | { op: 'open'; id: string }
  | { op: 'settle'; id: string; outcome: 'commit' | 'void' }
  | { op: 'release'; id: string }
  | { op: 'status'; limits: UploadLimits }
  | { op: 'spend'; nonce: string; expires: number }
  | { op: 'challenges'; client: string };

export interface Platform {
  env: Record<string, string | undefined>;
  clientIp(request: Request): string;
  /**
   * Runs one budget command against the SQLite database of `scope`. Commands for one scope must never interleave:
   * a Durable Object per scope on Cloudflare, a synchronous SQLite call on Node.
   */
  budget<T = unknown>(scope: string, command: BudgetCommand): Promise<T>;
  blobs: BlobStore;
  realtime(request: Request): Promise<Response>;
  waitUntil(work: Promise<unknown>): void;
  build?: string;
  startedAt?: number;
}
