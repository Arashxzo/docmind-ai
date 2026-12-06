import { NextResponse } from 'next/server';
import { getBackendReadiness, getOcrLimitsConfig } from '@/lib/config/env';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { ensureUserWorkspace, requireServerSession } from '@/lib/auth/session';
import {
  computeSha256Hex,
  detectDocumentMagicMimeType,
  stripDocumentExtension,
  validateSupportedDocumentMetadata,
} from '@/lib/pdf/validation';
import {
  createDocumentRecord,
  findDuplicateUserDocument,
} from '@/lib/repositories/postgresRepository';
import {
  assertSafeEntityId,
  PayloadTooLargeError,
  stripNullBytes,
} from '@/lib/security/http';
import { enforceRateLimit } from '@/lib/security/rateLimiter';
import { buildDocumentObjectKey, getObjectStorage } from '@/lib/storage';

export const dynamic = 'force-dynamic';

const MULTIPART_OVERHEAD_BYTES = 256 * 1024;

export async function POST(request: Request): Promise<NextResponse> {
  const csrfError = assertSameOriginMutation(request);
  if (csrfError) return csrfError;

  const readiness = getBackendReadiness();
  if (!readiness.backendConfigured) {
    return NextResponse.json(
      {
        error:
          'Document upload backend is not configured. Set DATABASE_URL, BETTER_AUTH_SECRET, and S3_* environment variables.',
        code: 'BACKEND_NOT_CONFIGURED',
        missingEnvVars: readiness.missingEnvVars,
      },
      { status: 503 },
    );
  }

  try {
    const session = await requireServerSession();
    await enforceRateLimit({
      request,
      scope: 'upload',
      userId: session.user.id,
    });

    const limits = getOcrLimitsConfig();
    const contentLengthHeader = request.headers.get('content-length');
    if (contentLengthHeader) {
      const declaredLength = Number.parseInt(contentLengthHeader, 10);
      if (
        Number.isFinite(declaredLength) &&
        declaredLength > limits.maxFileSizeBytes + MULTIPART_OVERHEAD_BYTES
      ) {
        throw new PayloadTooLargeError(limits.maxFileSizeBytes);
      }
    }

    const workspace = await ensureUserWorkspace({
      userId: session.user.id,
      userName: session.user.name,
      avatarUrl: session.user.image,
    });

    const formData = await request.formData();
    const fileEntry = formData.get('file');
    const categoryEntry = formData.get('category');
    const requestedIdEntry = formData.get('documentId');

    if (!(fileEntry instanceof File)) {
      return NextResponse.json(
        { error: 'A supported PDF, PNG, or JPEG file field ("file") is required.', code: 'BAD_REQUEST' },
        { status: 400 },
      );
    }

    const cleanFileName = stripNullBytes(fileEntry.name).slice(0, 240);
    const metaValidation = validateSupportedDocumentMetadata(
      {
        name: cleanFileName,
        type: fileEntry.type,
        size: fileEntry.size,
      },
      limits.maxFileSizeBytes,
    );

    if (!metaValidation.valid) {
      return NextResponse.json(
        {
          error: metaValidation.reason ?? 'Invalid document file.',
          code: metaValidation.code ?? 'INVALID_TYPE',
        },
        { status: metaValidation.code === 'FILE_TOO_LARGE' ? 413 : 400 },
      );
    }

    const buffer = await fileEntry.arrayBuffer();
    if (buffer.byteLength > limits.maxFileSizeBytes) {
      throw new PayloadTooLargeError(limits.maxFileSizeBytes);
    }

    const bytes = new Uint8Array(buffer);
    const detectedMimeType = detectDocumentMagicMimeType(bytes);

    if (!detectedMimeType) {
      return NextResponse.json(
        {
          error:
            'Invalid file signature. Uploaded file content must be a valid PDF (%PDF-), PNG, or JPEG.',
          code: 'INVALID_SIGNATURE',
        },
        { status: 400 },
      );
    }

    if (
      metaValidation.detectedMimeType &&
      metaValidation.detectedMimeType !== detectedMimeType
    ) {
      return NextResponse.json(
        {
          error: `File signature mismatch: "${cleanFileName}" appears to be ${detectedMimeType} instead of ${metaValidation.detectedMimeType}.`,
          code: 'INVALID_SIGNATURE',
        },
        { status: 400 },
      );
    }

    const contentHash = await computeSha256Hex(buffer);
    const existingDuplicate = await findDuplicateUserDocument(session.user.id, {
      contentHash,
      fileName: cleanFileName,
      fileSizeBytes: fileEntry.size,
    });

    if (existingDuplicate) {
      return NextResponse.json(
        {
          error: `Duplicate document detected: already uploaded as "${existingDuplicate.fileName}".`,
          code: 'DUPLICATE_FILE',
          existingDocumentId: existingDuplicate.id,
        },
        { status: 409 },
      );
    }

    const rawRequestedId =
      typeof requestedIdEntry === 'string' && requestedIdEntry.trim().length > 0
        ? assertSafeEntityId(requestedIdEntry.trim(), 'document ID')
        : `doc_${crypto.randomUUID()}`;

    const category =
      typeof categoryEntry === 'string' && stripNullBytes(categoryEntry).trim().length > 0
        ? stripNullBytes(categoryEntry).trim().slice(0, 64)
        : 'Research';

    const storage = getObjectStorage();
    const storageKey = buildDocumentObjectKey({
      userId: session.user.id,
      workspaceId: workspace.id,
      documentId: rawRequestedId,
      fileName: cleanFileName,
      mimeType: detectedMimeType,
    });

    await storage.putObject({
      key: storageKey,
      body: bytes,
      contentType: detectedMimeType,
      contentLength: bytes.byteLength,
      metadata: {
        ownerUserId: session.user.id,
        documentId: rawRequestedId,
      },
    });

    const cleanTitle =
      stripDocumentExtension(cleanFileName).replace(/[-_]+/g, ' ').trim() || cleanFileName;

    const isImage = detectedMimeType === 'image/png' || detectedMimeType === 'image/jpeg';

    try {
      const created = await createDocumentRecord({
        id: rawRequestedId,
        workspaceId: workspace.id,
        ownerUserId: session.user.id,
        title: cleanTitle,
        fileName: cleanFileName,
        fileSizeBytes: fileEntry.size,
        mimeType: detectedMimeType,
        pageCount: isImage ? 1 : 0,
        requiresOcr: isImage,
        ocrStatus: isImage ? 'required' : 'not_required',
        ocrRequiredPages: isImage ? [1] : [],
        storageKey,
        storageBucket: storage.getBucketName(),
        category,
        contentHash,
        status: isImage ? 'ocr_required' : 'validating',
        uploadProgress: isImage ? 45 : 26,
        processingStageLabel: isImage
          ? 'Image stored in private object storage · Ready for OCR'
          : 'Stored in private object storage · Extracting PDF text',
      });

      return NextResponse.json(
        { document: created },
        { status: 201, headers: { 'Cache-Control': 'no-store' } },
      );
    } catch (dbErr) {
      // Compensate by removing orphan S3 object if PostgreSQL insert fails
      await storage.deleteObject(storageKey).catch(() => undefined);
      throw dbErr;
    }
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to upload document.');
  }
}
