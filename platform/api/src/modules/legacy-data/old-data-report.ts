export interface OldDataOptions {
  /** false (default) = report only, change nothing. */
  apply?: boolean;
  /** Required to run at all when NODE_ENV=production. */
  allowProduction?: boolean;
}

export interface Failure {
  item: string;
  error: string;
}

export interface PicturesReport {
  checked: number;
  /** Pictures that hold hidden details (camera, place, time, comments). */
  due: string[];
  cleaned: string[];
  /** Pictures already clean whose size in the media register was still the old one. */
  registerDue: number;
  registerCorrected: number;
  /** Damaged pictures that hold hidden details: left as they are, a person has to decide. */
  damaged: string[];
  /** Files among the pictures that are not a JPEG, PNG, WebP or GIF: left as they are. */
  notPictures: string[];
  failed: Failure[];
}

export interface DocumentsReport {
  /** Uploaded visa documents that older versions kept in the public folder. */
  due: string[];
  moved: string[];
  /** The record names a file that is nowhere: it has to be uploaded again. */
  missing: string[];
  /** Files in the old folder that no record names: left as they are. */
  unreferenced: string[];
  failed: Failure[];
}

export interface ReviewCount {
  what: string;
  tenantId: string | null;
  count: number;
}

export interface OldFilesReport {
  mode: 'report' | 'apply';
  driver: string;
  pictures: PicturesReport;
  documents: DocumentsReport;
  /** Old-style records only a person can judge. Counted, never changed. */
  review: ReviewCount[];
}

export interface OldAuditRowsReport {
  mode: 'report' | 'apply';
  checked: number;
  /** Rows that hold more than new versions write. */
  due: number;
  cleaned: number;
  /** Rows kept whole because they are the only copy of a document list that was replaced. */
  recoveryCopies: number;
}
