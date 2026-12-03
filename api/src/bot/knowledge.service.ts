import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export interface KnowledgeInput {
  title: string;
  kind: string;
  body: string;
  tags: string[];
  /** Phase 12: null means every brand. */
  brand_id?: string | null;
}

const CHUNK_SIZE = 800;

export function chunkText(text: string): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const part of text.split(/\n\s*\n/).flatMap((block) => block.match(new RegExp(`[\\s\\S]{1,${CHUNK_SIZE}}`, 'g')) ?? [])) {
    if (current && current.length + part.length + 2 > CHUNK_SIZE) {
      chunks.push(current.trim());
      current = '';
    }
    current += `${current ? '\n\n' : ''}${part}`;
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

@Injectable()
export class KnowledgeService {
  constructor(private readonly prisma: PrismaService) {}

  async list(brandId?: string) {
    const rows = await this.prisma.kbDocument.findMany({
      where: brandId ? { OR: [{ brand_id: brandId }, { brand_id: null }] } : {},
      orderBy: { updated_at: 'desc' },
      include: { _count: { select: { chunks: true } } },
    });
    return rows.map(({ _count, ...row }) => ({ ...row, chunk_count: _count.chunks }));
  }

  private async index(id: string) {
    const doc = await this.prisma.kbDocument.findUniqueOrThrow({ where: { id } });
    const chunks = chunkText(`${doc.title}\n\n${doc.body}`);
    await this.prisma.$transaction([
      this.prisma.kbChunk.deleteMany({ where: { document_id: id } }),
      this.prisma.kbChunk.createMany({
        data: chunks.map((text) => ({ text, document_id: id, source: doc.kind, tags: doc.tags })),
      }),
      this.prisma.kbDocument.update({ where: { id }, data: { indexed_at: new Date() } }),
    ]);
  }

  private async checkBrand(input: KnowledgeInput) {
    if (input.brand_id && !(await this.prisma.brand.findUnique({ where: { id: input.brand_id }, select: { id: true } }))) {
      throw new BadRequestException('Choose a brand that exists.');
    }
  }

  async create(input: KnowledgeInput) {
    await this.checkBrand(input);
    const doc = await this.prisma.kbDocument.create({ data: input });
    await this.index(doc.id);
    return doc;
  }

  async update(id: string, input: KnowledgeInput) {
    await this.ensure(id);
    await this.checkBrand(input);
    const doc = await this.prisma.kbDocument.update({ where: { id }, data: input });
    await this.index(id);
    return doc;
  }

  async remove(id: string) {
    await this.ensure(id);
    await this.prisma.kbDocument.delete({ where: { id } });
    return { ok: true };
  }

  async reindex() {
    const docs = await this.prisma.kbDocument.findMany({ select: { id: true } });
    for (const doc of docs) await this.index(doc.id);
    return { documents: docs.length };
  }

  private async ensure(id: string) {
    if (!(await this.prisma.kbDocument.findUnique({ where: { id }, select: { id: true } }))) {
      throw new NotFoundException('Document not found.');
    }
  }

  /** Phase 12: with a brand, only that brand's documents and the shared ones. */
  async search(text: string, take = 5, brandId: string | null = null): Promise<string[]> {
    const words = [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].slice(0, 20);
    if (!words.length) return [];
    const query = words.join(' | ');
    const rows = await this.prisma.$queryRaw<{ text: string }[]>`
      SELECT c.text FROM kb_chunks c
      LEFT JOIN kb_documents d ON d.id = c.document_id
      WHERE to_tsvector('simple', c.text) @@ to_tsquery('simple', ${query})
        AND (${brandId}::uuid IS NULL OR d.brand_id IS NULL OR d.brand_id = ${brandId}::uuid)
      ORDER BY ts_rank(to_tsvector('simple', c.text), to_tsquery('simple', ${query})) DESC
      LIMIT ${take}`;
    return rows.map((row) => row.text);
  }
}
