import type { Conversation, PdfDocument, WorkspaceSettings } from '../types';

export const DEFAULT_WORKSPACE_SETTINGS: WorkspaceSettings = {
  profile: {
    id: 'usr_phase1_lead',
    fullName: 'Elena Vance',
    email: 'elena.vance@northstarlabs.io',
    role: 'Principal Product Counsel',
    organization: 'Northstar Research Group',
    avatarUrl: '/images/avatar_workspace_user.jpg',
  },
  ai: {
    preferredModel: 'balanced',
    citationStrictness: 'strict',
    maxContextChunks: 8,
    includePagePreviews: true,
    streamResponses: true,
  },
  appearance: {
    theme: 'light',
    surfaceTone: 'graphite',
    density: 'comfortable',
  },
};

export const SEED_DOCUMENTS: PdfDocument[] = [
  {
    id: 'doc_q3_financial_review',
    workspaceId: 'ws_default',
    title: 'Q3 Enterprise Financial & Margin Review',
    fileName: 'Q3-Enterprise-Financial-Review-2026.pdf',
    fileSizeBytes: 3_480_120,
    pageCount: 18,
    mimeType: 'application/pdf',
    status: 'ready',
    uploadProgress: 100,
    uploadedAt: '2026-12-01T14:22:00.000Z',
    updatedAt: '2026-12-01T14:25:00.000Z',
    storageKey: 'workspaces/ws_default/pdfs/q3-enterprise-financial-review-2026.pdf',
    category: 'Financial',
    summary:
      'Quarterly operating performance covering enterprise ARR expansion, gross margin stability at 78.4%, and cloud inference cost controls.',
    pages: [
      {
        pageNumber: 1,
        heading: 'Executive Summary & Operating Highlights',
        content:
          'Enterprise annual recurring revenue reached $48.6M in Q3, representing 34% year-over-year expansion driven by multi-year platform agreements across financial services and healthcare accounts. Net dollar retention remained at 121% while gross margin improved 160 bps sequentially.',
        highlights: [
          {
            id: 'hl_fin_p1',
            pageNumber: 1,
            label: 'ARR & Retention Baseline',
            excerpt:
              'Enterprise annual recurring revenue reached $48.6M in Q3, representing 34% year-over-year expansion with 121% net dollar retention.',
          },
        ],
      },
      {
        pageNumber: 2,
        heading: 'Gross Margin & Infrastructure Economics',
        content:
          'Combined compute and storage expenditure accounted for 14.2% of revenue, down from 16.8% in Q2 following tiered vector cache compression and cold archival migration for inactive document corpora.',
        highlights: [
          {
            id: 'hl_fin_p2',
            pageNumber: 2,
            label: 'Inference Cost Reduction',
            excerpt:
              'Compute and storage expenditure declined to 14.2% of revenue following tiered vector cache compression.',
          },
        ],
      },
      {
        pageNumber: 3,
        heading: 'Q4 Capital Allocation & Guidance',
        content:
          'Management projects Q4 operating cash flow between $7.1M and $7.8M, prioritizing SOC 2 Type II continuous monitoring automation and European data residency clusters in Frankfurt.',
        highlights: [
          {
            id: 'hl_fin_p3',
            pageNumber: 3,
            label: 'Frankfurt Residency Investment',
            excerpt:
              'Prioritizing SOC 2 Type II continuous monitoring automation and European data residency clusters in Frankfurt.',
          },
        ],
      },
    ],
  },
  {
    id: 'doc_msa_meridian',
    workspaceId: 'ws_default',
    title: 'Meridian Master Services Agreement (2026)',
    fileName: 'Meridian-MSA-Executed-2026.pdf',
    fileSizeBytes: 1_924_600,
    pageCount: 24,
    mimeType: 'application/pdf',
    status: 'ready',
    uploadProgress: 100,
    uploadedAt: '2026-11-29T09:10:00.000Z',
    updatedAt: '2026-11-29T09:14:00.000Z',
    storageKey: 'workspaces/ws_default/pdfs/meridian-msa-executed-2026.pdf',
    category: 'Legal',
    summary:
      'Executed master services agreement detailing SLA uptime commitments (99.95%), data processing addendum obligations, and 60-day renewal notice clauses.',
    pages: [
      {
        pageNumber: 1,
        heading: 'Section 1 — Scope & Definitions',
        content:
          'This Master Services Agreement governs enterprise software licensing, document storage, and retrieval APIs provisioned for Meridian Holdings LLC across North American and EU workspaces.',
      },
      {
        pageNumber: 4,
        heading: 'Section 4.2 — Term, Renewal & Termination Notice',
        content:
          'The initial subscription term runs for thirty-six (36) months from the Effective Date. Either party may elect not to renew by delivering written notice at least sixty (60) calendar days prior to the expiration of the then-current term. Material breach cure period is thirty (30) days.',
        highlights: [
          {
            id: 'hl_msa_p4',
            pageNumber: 4,
            label: 'Renewal & Notice Period',
            excerpt:
              'Either party may elect not to renew by delivering written notice at least sixty (60) calendar days prior to the expiration of the then-current term.',
          },
        ],
      },
      {
        pageNumber: 9,
        heading: 'Section 9.1 — Service Level Agreement & Remedies',
        content:
          'Provider guarantees 99.95% monthly platform availability excluding scheduled maintenance windows announced 72 hours in advance. Service credits accrue at 5% of monthly fees per 0.10% shortfall.',
        highlights: [
          {
            id: 'hl_msa_p9',
            pageNumber: 9,
            label: 'SLA Availability Guarantee',
            excerpt:
              'Provider guarantees 99.95% monthly platform availability; credits accrue at 5% of monthly fees per 0.10% shortfall.',
          },
        ],
      },
    ],
  },
  {
    id: 'doc_rag_architecture',
    workspaceId: 'ws_default',
    title: 'Hybrid Retrieval & Pgvector Indexing Spec',
    fileName: 'Hybrid-RAG-Pgvector-Architecture-v2.pdf',
    fileSizeBytes: 5_112_880,
    pageCount: 32,
    mimeType: 'application/pdf',
    status: 'ready',
    uploadProgress: 100,
    uploadedAt: '2026-11-26T17:45:00.000Z',
    updatedAt: '2026-11-26T17:50:00.000Z',
    storageKey: 'workspaces/ws_default/pdfs/hybrid-rag-pgvector-architecture-v2.pdf',
    category: 'Technical',
    summary:
      'Internal engineering specification describing PostgreSQL pgvector HNSW indexing, reciprocal rank fusion with BM25, and deterministic page-anchor citation extraction.',
    pages: [
      {
        pageNumber: 1,
        heading: 'Architectural Overview',
        content:
          'DocMind Phase 2 combines dense 1536-dimensional embeddings stored in PostgreSQL pgvector with lexical tsvector scoring via Reciprocal Rank Fusion (k=60) to prevent acronym and clause-number drift.',
        highlights: [
          {
            id: 'hl_rag_p1',
            pageNumber: 1,
            label: 'Hybrid RRF Strategy',
            excerpt:
              'Combines dense embeddings in PostgreSQL pgvector with lexical tsvector scoring via Reciprocal Rank Fusion (k=60).',
          },
        ],
      },
      {
        pageNumber: 6,
        heading: 'Chunking & Page Boundary Preservation',
        content:
          'Each PDF page is segmented into 450-token overlapping windows (64-token stride) while preserving exact pageNumber and bounding-box span coordinates so every citation resolves to a deterministic source anchor.',
        highlights: [
          {
            id: 'hl_rag_p6',
            pageNumber: 6,
            label: 'Citation Span Anchoring',
            excerpt:
              'Each page is segmented into 450-token windows preserving exact pageNumber and bounding-box span coordinates.',
          },
        ],
      },
    ],
  },
  {
    id: 'doc_eu_ai_compliance',
    workspaceId: 'ws_default',
    title: 'EU Data Residency & Audit Readiness Checklist',
    fileName: 'EU-Residency-Compliance-Audit-2026.pdf',
    fileSizeBytes: 2_310_400,
    pageCount: 14,
    mimeType: 'application/pdf',
    status: 'extracting',
    uploadProgress: 68,
    processingStageLabel: 'Sample fixture · Extracting text',
    uploadedAt: '2026-12-03T11:05:00.000Z',
    updatedAt: '2026-12-03T11:06:00.000Z',
    storageKey: 'workspaces/ws_default/pdfs/eu-residency-compliance-Audit-2026.pdf',
    category: 'Operations',
    isSeedFixture: true,
    summary:
      'Operational checklist covering GDPR sub-processor disclosures, KMS envelope encryption keys, and retention sweep schedules.',
    pages: [
      {
        pageNumber: 1,
        heading: 'Sub-Processor & Encryption Controls',
        content:
          'All tenant PDFs encrypted at rest with tenant-scoped KMS keys. Metadata records in PostgreSQL isolate tenant_id via row-level security policies.',
      },
    ],
  },
];

export const SEED_CONVERSATIONS: Conversation[] = [
  {
    id: 'conv_msa_renewal_audit',
    workspaceId: 'ws_default',
    title: 'Meridian MSA renewal notice & SLA terms',
    documentIds: ['doc_msa_meridian'],
    createdAt: '2026-12-02T10:15:00.000Z',
    updatedAt: '2026-12-02T10:18:00.000Z',
    isSamplePreview: true,
    messages: [
      {
        id: 'msg_seed_1',
        conversationId: 'conv_msa_renewal_audit',
        role: 'user',
        content:
          'What is the required non-renewal notice window and SLA uptime commitment in the Meridian MSA?',
        createdAt: '2026-12-02T10:15:00.000Z',
        contextDocumentIds: ['doc_msa_meridian'],
      },
      {
        id: 'msg_seed_2',
        conversationId: 'conv_msa_renewal_audit',
        role: 'assistant',
        content:
          'Sample Citation Preview (Phase 1 Workspace Fixture): Under Section 4.2, either party must provide at least 60 calendar days of written notice prior to term expiration to opt out of renewal, with a 30-day cure period for material breaches. Section 9.1 sets the monthly uptime SLA at 99.95%, issuing 5% fee credits per 0.10% shortfall.',
        createdAt: '2026-12-02T10:15:12.000Z',
        contextDocumentIds: ['doc_msa_meridian'],
        citations: [
          {
            id: 'cit_msa_1',
            documentId: 'doc_msa_meridian',
            documentName: 'Meridian-MSA-Executed-2026.pdf',
            pageNumber: 4,
            highlightId: 'hl_msa_p4',
            excerpt:
              'Either party may elect not to renew by delivering written notice at least sixty (60) calendar days prior to expiration.',
          },
          {
            id: 'cit_msa_2',
            documentId: 'doc_msa_meridian',
            documentName: 'Meridian-MSA-Executed-2026.pdf',
            pageNumber: 9,
            highlightId: 'hl_msa_p9',
            excerpt:
              'Provider guarantees 99.95% monthly platform availability; credits accrue at 5% of monthly fees per 0.10% shortfall.',
          },
        ],
      },
    ],
  },
  {
    id: 'conv_q3_margin_rag',
    workspaceId: 'ws_default',
    title: 'Q3 margin drivers & pgvector chunking spec',
    documentIds: ['doc_q3_financial_review', 'doc_rag_architecture'],
    createdAt: '2026-12-01T16:40:00.000Z',
    updatedAt: '2026-12-01T16:42:00.000Z',
    isSamplePreview: true,
    messages: [
      {
        id: 'msg_seed_3',
        conversationId: 'conv_q3_margin_rag',
        role: 'user',
        content:
          'How did vector cache optimization impact Q3 infrastructure spend, and how are chunks sized in the v2 spec?',
        createdAt: '2026-12-01T16:40:00.000Z',
        contextDocumentIds: ['doc_q3_financial_review', 'doc_rag_architecture'],
      },
      {
        id: 'msg_seed_4',
        conversationId: 'conv_q3_margin_rag',
        role: 'assistant',
        content:
          'Sample Citation Preview (Phase 1 Workspace Fixture): Combined compute and storage expenditure fell from 16.8% of revenue in Q2 to 14.2% in Q3 via tiered vector cache compression. Meanwhile, the Hybrid RAG v2 specification segments PDF pages into 450-token windows with a 64-token overlap to preserve page-level citation spans.',
        createdAt: '2026-12-01T16:40:15.000Z',
        contextDocumentIds: ['doc_q3_financial_review', 'doc_rag_architecture'],
        citations: [
          {
            id: 'cit_fin_1',
            documentId: 'doc_q3_financial_review',
            documentName: 'Q3-Enterprise-Financial-Review-2026.pdf',
            pageNumber: 2,
            highlightId: 'hl_fin_p2',
            excerpt:
              'Compute and storage expenditure declined to 14.2% of revenue following tiered vector cache compression.',
          },
          {
            id: 'cit_rag_1',
            documentId: 'doc_rag_architecture',
            documentName: 'Hybrid-RAG-Pgvector-Architecture-v2.pdf',
            pageNumber: 6,
            highlightId: 'hl_rag_p6',
            excerpt:
              'Each page is segmented into 450-token windows preserving exact pageNumber and bounding-box span coordinates.',
          },
        ],
      },
    ],
  },
];
