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
import { buildDocumentObjectKey, getObjectStorage } from '@/lib/storage';

export const dynamic = 'force-dynamic';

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

    const limits = getOcrLimitsConfig();
    const metaValidation = validateSupportedDocumentMetadata(
      {
        name: fileEntry.name,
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
        { status: 400 },
      );
    }

    const buffer = await fileEntry.arrayBuffer();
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
          error: `File signature mismatch: "${fileEntry.name}" appears to be ${detectedMimeType} instead of ${metaValidation.detectedMimeType}.`,
          code: 'INVALID_SIGNATURE',
        },
        { status: 400 },
      );
    }

    const contentHash = await computeSha256Hex(buffer);
    const existingDuplicate = await findDuplicateUserDocument(session.user.id, {
      contentHash,
      fileName: fileEntry.name,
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
      typeof requestedIdEntry === 'string' && /^[a-zA-Z0-9_-]{8,80}$/.test(requestedIdEntry.trim())
        ? requestedIdEntry.trim()
        : `doc_${crypto.randomUUID()}`;

    const category =
      typeof categoryEntry === 'string' && categoryEntry.trim().length > 0
        ? categoryEntry.trim().slice(0, 64)
        : 'Research';

    const storage = getObjectStorage();
    const storageKey = buildDocumentObjectKey({
      userId: session.user.id,
      workspaceId: workspace.id,
      documentId: rawRequestedId,
      fileName: fileEntry.name,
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
      stripDocumentExtension(fileEntry.name).replace(/[-_]+/g, ' ').trim() || fileEntry.name;

    const isImage = detectedMimeType === 'image/png' || detectedMimeType === 'image/jpeg';

    try {
      const created = await createDocumentRecord({
        id: rawRequestedId,
        workspaceId: workspace.id,
        ownerUserId: session.user.id,
        title: cleanTitle,
        fileName: fileEntry.name,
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

      return NextResponse.json({ document: created }, { status: 201 });
    } catch (dbErr) {
      // Compensate by removing orphan S3 object if PostgreSQL insert fails
      await storage.deleteObject(storageKey).catch(() => undefined);
      throw dbErr;
    }
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Failed to upload document.');
  }
}
