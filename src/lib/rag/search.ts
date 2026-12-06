import { and, eq } from 'drizzle-orm';
import { getDb, getPgPool } from '@/lib/db';
import { workspaces } from '@/lib/db/schema';
import {
  resolveEffectiveEmbeddingConfig,
  type ResolvedEmbeddingConfiguration,
} from '@/lib/embeddings/configResolver';
import { assertEmbeddingCompatibility } from '@/lib/embeddings/fingerprint';
import {
  type EmbeddingProviderRegistry,
  getEmbeddingProviderRegistry,
} from '@/lib/embeddings/registry';
import {
  type EmbeddingAdapterRuntimeOptions,
  EmbeddingProviderError,
} from '@/lib/embeddings/types';
import { filterOwnedDocumentIds } from '@/lib/repositories/postgresRepository';

export const INDEXED_VECTOR_DIMENSIONS = new Set([384, 512, 768, 1024, 1536]);
export const HALFVEC_INDEXED_DIMENSIONS = new Set([3072]);

export interface SemanticSearchMatch {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  fileName: string;
  pageNumber: number;
  chunkIndex: number;
  content: string;
  extractionSource?: 'native' | 'ocr';
  similarity: number;
  distance: number;
  providerId: string;
  model: string;
  dimensions: number;
  configFingerprint: string;
}

export interface SemanticSearchResult {
  query: string;
  providerId: string;
  model: string;
  dimensions: number;
  configFingerprint: string;
  matches: SemanticSearchMatch[];
}

export function formatPgVectorLiteral(vector: number[]): string {
  for (let i = 0; i < vector.length; i += 1) {
    if (typeof vector[i] !== 'number' || !Number.isFinite(vector[i])) {
      throw new EmbeddingProviderError({
        code: 'INVALID_RESPONSE',
        providerId: 'rag',
        message: 'Query embedding contains invalid non-finite numeric values.',
      });
    }
  }
  return `[${vector.join(',')}]`;
}

export function getPgVectorColumnExpression(dimensions: number): {
  columnExpr: string;
  paramCast: string;
} {
  if (!Number.isInteger(dimensions) || dimensions < 1 || dimensions > 16384) {
    throw new EmbeddingProviderError({
      code: 'DIMENSION_MISMATCH',
      providerId: 'rag',
      message: `Invalid embedding dimension "${dimensions}" for pgvector retrieval.`,
    });
  }

  if (INDEXED_VECTOR_DIMENSIONS.has(dimensions)) {
    return {
      columnExpr: `(e.embedding::vector(${dimensions}))`,
      paramCast: `vector(${dimensions})`,
    };
  }

  if (HALFVEC_INDEXED_DIMENSIONS.has(dimensions)) {
    return {
      columnExpr: `(e.embedding::halfvec(3072))`,
      paramCast: 'halfvec(3072)',
    };
  }

  return {
    columnExpr: '(e.embedding::vector)',
    paramCast: 'vector',
  };
}

export function distanceToCosineSimilarity(distance: number): number {
  if (typeof distance !== 'number' || !Number.isFinite(distance)) return 0;
  const sim = 1 - distance;
  return Math.max(-1, Math.min(1, Number(sim.toFixed(6))));
}

export function buildSemanticSearchSql(params: {
  userId: string;
  workspaceId: string;
  configFingerprint: string;
  dimensions: number;
  queryVector: number[];
  topK: number;
  minSimilarity?: number;
  documentIds?: string[];
}): { text: string; values: unknown[] } {
  const vectorLiteral = formatPgVectorLiteral(params.queryVector);
  const { columnExpr, paramCast } = getPgVectorColumnExpression(params.dimensions);
  const safeTopK = Math.min(Math.max(Math.trunc(params.topK), 1), 50);

  const values: unknown[] = [
    vectorLiteral,
    params.userId,
    params.workspaceId,
    params.configFingerprint,
    params.dimensions,
  ];

  const whereClauses: string[] = [
    'e.owner_user_id = $2',
    'e.workspace_id = $3',
    'e.config_fingerprint = $4',
    'e.dimensions = $5',
    "e.status = 'ready'",
    'e.embedding IS NOT NULL',
    'd.owner_user_id = $2',
    'd.workspace_id = $3',
    "d.status = 'ready'",
  ];

  if (params.documentIds && params.documentIds.length > 0) {
    values.push(params.documentIds);
    whereClauses.push(`e.document_id = ANY($${values.length}::text[])`);
  }

  if (typeof params.minSimilarity === 'number' && Number.isFinite(params.minSimilarity)) {
    const maxDistance = 1 - params.minSimilarity;
    values.push(maxDistance);
    whereClauses.push(`(${columnExpr} <=> $1::${paramCast}) <= $${values.length}`);
  }

  values.push(safeTopK);
  const limitParam = `$${values.length}`;

  const text = `
SELECT
  e.chunk_id AS "chunkId",
  e.document_id AS "documentId",
  d.title AS "documentTitle",
  d.file_name AS "fileName",
  c.page_number AS "pageNumber",
  c.chunk_index AS "chunkIndex",
  c.content AS "content",
  p.extraction_source AS "extractionSource",
  e.provider_id AS "providerId",
  e.model AS "model",
  e.dimensions AS "dimensions",
  e.config_fingerprint AS "configFingerprint",
  (${columnExpr} <=> $1::${paramCast}) AS "distance"
FROM document_chunk_embeddings e
INNER JOIN document_chunks c
  ON c.id = e.chunk_id
  AND c.owner_user_id = e.owner_user_id
INNER JOIN documents d
  ON d.id = e.document_id
  AND d.owner_user_id = e.owner_user_id
LEFT JOIN document_pages p
  ON p.document_id = c.document_id
  AND p.owner_user_id = c.owner_user_id
  AND p.page_number = c.page_number
WHERE ${whereClauses.join('\n  AND ')}
ORDER BY ${columnExpr} <=> $1::${paramCast} ASC
LIMIT ${limitParam}
  `.trim();

  return { text, values };
}

export interface SemanticSearchDependencies {
  resolveConfig: (
    userId: string,
    workspaceId: string,
  ) => Promise<ResolvedEmbeddingConfiguration>;
  verifyWorkspaceOwnership: (userId: string, workspaceId: string) => Promise<boolean>;
  filterOwnedDocumentIds: (userId: string, documentIds: string[]) => Promise<string[]>;
  executeQuery: (
    sqlText: string,
    values: unknown[],
  ) => Promise<Array<Record<string, unknown>>>;
  registry: Pick<EmbeddingProviderRegistry, 'get'>;
}

const defaultDeps: SemanticSearchDependencies = {
  resolveConfig: (userId, workspaceId) => resolveEffectiveEmbeddingConfig(userId, workspaceId),
  verifyWorkspaceOwnership: async (userId, workspaceId) => {
    const db = getDb();
    const rows = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(and(eq(workspaces.id, workspaceId), eq(workspaces.ownerUserId, userId)))
      .limit(1);
    return rows.length > 0;
  },
  filterOwnedDocumentIds: (userId, ids) => filterOwnedDocumentIds(userId, ids),
  executeQuery: async (sqlText, values) => {
    const pool = getPgPool();
    const res = await pool.query(sqlText, values);
    return res.rows as Array<Record<string, unknown>>;
  },
  registry: getEmbeddingProviderRegistry(),
};

export async function semanticSearchDocuments(
  params: {
    userId: string;
    workspaceId: string;
    query: string;
    topK?: number;
    minSimilarity?: number;
    documentIds?: string[];
  },
  runtimeOptions?: EmbeddingAdapterRuntimeOptions,
  deps: SemanticSearchDependencies = defaultDeps,
): Promise<SemanticSearchResult> {
  const trimmedQuery = params.query.trim();
  if (!trimmedQuery) {
    throw new EmbeddingProviderError({
      code: 'INVALID_CONFIG',
      providerId: 'rag',
      message: 'Search query cannot be empty.',
    });
  }
  if (trimmedQuery.length > 8_000) {
    throw new EmbeddingProviderError({
      code: 'INVALID_CONFIG',
      providerId: 'rag',
      message: 'Search query exceeds maximum allowed length (8000 characters).',
    });
  }

  const ownsWorkspace = await deps.verifyWorkspaceOwnership(params.userId, params.workspaceId);
  if (!ownsWorkspace) {
    throw new EmbeddingProviderError({
      code: 'INVALID_CONFIG',
      providerId: 'rag',
      message: 'Workspace access denied.',
    });
  }

  const resolved = await deps.resolveConfig(params.userId, params.workspaceId);
  const adapter = deps.registry.get(resolved.config.providerId);

  let scopedDocIds: string[] | undefined;
  if (Array.isArray(params.documentIds) && params.documentIds.length > 0) {
    scopedDocIds = await deps.filterOwnedDocumentIds(params.userId, params.documentIds);
    if (scopedDocIds.length === 0) {
      return {
        query: trimmedQuery,
        providerId: resolved.config.providerId,
        model: resolved.config.model,
        dimensions: resolved.config.dimensions,
        configFingerprint: resolved.fingerprint,
        matches: [],
      };
    }
  }

  const queryVector = await adapter.embedSingle(trimmedQuery, resolved.config, runtimeOptions);
  if (queryVector.length !== resolved.config.dimensions) {
    throw new EmbeddingProviderError({
      code: 'DIMENSION_MISMATCH',
      providerId: resolved.config.providerId,
      message: `Query embedding vector length (${queryVector.length}) does not match configured dimensions (${resolved.config.dimensions}).`,
    });
  }

  const queryForSearch = buildSemanticSearchSql({
    userId: params.userId,
    workspaceId: params.workspaceId,
    configFingerprint: resolved.fingerprint,
    dimensions: resolved.config.dimensions,
    queryVector,
    topK: params.topK ?? 8,
    minSimilarity: params.minSimilarity,
    documentIds: scopedDocIds,
  });

  const rows = await deps.executeQuery(queryForSearch.text, queryForSearch.values);

  const matches: SemanticSearchMatch[] = rows.map((row) => {
    const rowDim = Number(row.dimensions ?? resolved.config.dimensions);
    const rowFp = String(row.configFingerprint ?? resolved.fingerprint);
    assertEmbeddingCompatibility(
      {
        configFingerprint: resolved.fingerprint,
        dimensions: resolved.config.dimensions,
        providerId: resolved.config.providerId,
      },
      {
        configFingerprint: rowFp,
        dimensions: rowDim,
      },
    );

    const distance = Number(row.distance ?? 1);
    const rawSource = typeof row.extractionSource === 'string' ? row.extractionSource : undefined;
    const extractionSource: 'native' | 'ocr' | undefined =
      rawSource === 'ocr' ? 'ocr' : rawSource === 'native' ? 'native' : undefined;

    return {
      chunkId: String(row.chunkId),
      documentId: String(row.documentId),
      documentTitle: String(row.documentTitle),
      fileName: String(row.fileName),
      pageNumber: Number(row.pageNumber),
      chunkIndex: Number(row.chunkIndex),
      content: String(row.content),
      ...(extractionSource ? { extractionSource } : {}),
      distance,
      similarity: distanceToCosineSimilarity(distance),
      providerId: String(row.providerId),
      model: String(row.model),
      dimensions: rowDim,
      configFingerprint: rowFp,
    };
  });

  return {
    query: trimmedQuery,
    providerId: resolved.config.providerId,
    model: resolved.config.model,
    dimensions: resolved.config.dimensions,
    configFingerprint: resolved.fingerprint,
    matches,
  };
}
