import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { MessageDirection, PolicyFlag, Prisma, RiskLevel } from '@prisma/client';
import type { DesignReport } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { friendlyError, AiService, DesignReading, ImageInput } from '../bot/ai.service';
import { WhatsAppAdapter } from '../channels/whatsapp.adapter';
import { PrismaService } from '../prisma/prisma.service';

/** Images bigger than this are not sent to the AI. Groq accepts about 4 MB. */
const MAX_IMAGE_BYTES = 3_800_000;
/** At most this many new images are read per client message, to keep replies fast. */
const MAX_PER_RUN = 3;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

const RISK: Record<string, RiskLevel> = { none: RiskLevel.NONE, low: RiskLevel.LOW, medium: RiskLevel.MEDIUM, high: RiskLevel.HIGH };
const POLICY: Record<string, PolicyFlag> = { clear: PolicyFlag.CLEAR, review: PolicyFlag.REVIEW, blocked: PolicyFlag.BLOCKED };

type ReportRow = DesignReport;

interface PendingImage {
  message_id: string;
  index: number;
  file_id?: string;
  media_id?: string;
}

const isRisky = (level: RiskLevel) => level === RiskLevel.MEDIUM || level === RiskLevel.HIGH;

/** Pure rule, unit tested: what the bot must do after reading new images. */
export function designDecision(reports: Pick<ReportRow, 'policy_flag' | 'ip_risk' | 'copy_risk'>[]): 'decline' | 'human' | 'continue' {
  if (reports.some((report) => report.policy_flag === PolicyFlag.BLOCKED)) return 'decline';
  if (reports.some((report) => isRisky(report.ip_risk) || isRisky(report.copy_risk))) return 'human';
  return 'continue';
}

/** A report is clear for quoting when nothing risky or unread is left. */
export function reportCleared(report: Pick<ReportRow, 'policy_flag' | 'ip_risk' | 'copy_risk'>) {
  return report.policy_flag === PolicyFlag.CLEAR && !isRisky(report.ip_risk) && !isRisky(report.copy_risk);
}

@Injectable()
export class DesignAnalystService {
  private readonly logger = new Logger(DesignAnalystService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiService,
    private readonly whatsapp: WhatsAppAdapter,
    private readonly audit: AuditService,
  ) {}

  /** Client images that have no report yet, newest last. */
  private async pending(leadId: string): Promise<PendingImage[]> {
    const messages = await this.prisma.leadMessage.findMany({
      where: { lead_id: leadId, direction: MessageDirection.IN },
      orderBy: { sent_at: 'asc' },
      select: { id: true, attachments: true },
    });
    const done = await this.prisma.designReport.findMany({
      where: { message_id: { in: messages.map((message) => message.id) } },
      select: { message_id: true, attachment_index: true },
    });
    const seen = new Set(done.map((report) => `${report.message_id}:${report.attachment_index}`));
    const images: PendingImage[] = [];
    for (const message of messages) {
      const attachments = message.attachments as { kind?: string; file_id?: string; media_id?: string; mime_type?: string }[];
      attachments.forEach((file, index) => {
        const isImage = file.kind === 'image' || (file.mime_type ?? '').startsWith('image/');
        if (isImage && !seen.has(`${message.id}:${index}`)) {
          images.push({ message_id: message.id, index, file_id: file.file_id, media_id: file.media_id });
        }
      });
    }
    return images;
  }

  private async load(leadId: string, image: PendingImage): Promise<ImageInput> {
    if (image.file_id) {
      const file = await this.prisma.leadFile.findFirst({ where: { id: image.file_id, lead_id: leadId } });
      if (!file) throw new Error('The image file is missing.');
      return { mime_type: file.mime_type, data: Buffer.from(file.data) };
    }
    if (image.media_id) {
      const file = await this.whatsapp.downloadMedia(image.media_id);
      return { mime_type: file.mime_type.split(';')[0].trim(), data: file.data };
    }
    throw new Error('The image file is missing.');
  }

  /**
   * Reads every new client image and stores one report per image.
   * A failed reading is stored too, marked for human review, so the chat never stops.
   */
  async analysePending(leadId: string, language: string | null): Promise<ReportRow[]> {
    const images = (await this.pending(leadId)).slice(-MAX_PER_RUN);
    if (!images.length) return [];
    const brief = await this.prisma.brief.upsert({ where: { lead_id: leadId }, create: { lead_id: leadId }, update: {} });
    const context = `The client writes in: ${language ?? 'unknown, use simple English'}. Known brief: ${JSON.stringify({
      art_type: brief.art_type,
      purpose: brief.purpose,
      style: brief.style,
      budget_tier: brief.budget_tier,
    })}`;
    const created: ReportRow[] = [];
    for (const image of images) {
      let reading: DesignReading | null = null;
      let error: string | null = null;
      try {
        const input = await this.load(leadId, image);
        if (!IMAGE_TYPES.includes(input.mime_type)) throw new Error('Only JPG, PNG or WebP images can be read.');
        if (input.data.length > MAX_IMAGE_BYTES) throw new Error('This image is larger than 3.8 MB. Ask the client for a smaller photo.');
        reading = await this.ai.analyseImage(input, context);
      } catch (cause) {
        error = friendlyError(cause);
        this.logger.warn(`Design analysis failed for lead ${leadId}: ${error}`);
        await this.ai.recordFailure(cause);
      }
      const report = await this.prisma.designReport.upsert({
        where: { message_id_attachment_index: { message_id: image.message_id, attachment_index: image.index } },
        create: {
          brief_id: brief.id,
          message_id: image.message_id,
          attachment_index: image.index,
          image_url: `/api/leads/${leadId}/messages/${image.message_id}/attachments/${image.index}`,
          ...this.columns(reading, error),
        },
        update: {},
      });
      created.push(report);
    }
    await this.audit.record({
      actorId: null,
      action: 'design.analysed',
      entityType: 'lead',
      entityId: leadId,
      details: { images: created.length, failed: created.filter((report) => report.error).length },
    });
    return created;
  }

  private columns(reading: DesignReading | null, error: string | null) {
    if (!reading) {
      return {
        report_json: {} as Prisma.InputJsonValue,
        policy_flag: PolicyFlag.REVIEW,
        ip_risk: RiskLevel.NONE,
        copy_risk: RiskLevel.NONE,
        complexity: null,
        error,
      };
    }
    return {
      report_json: reading as unknown as Prisma.InputJsonValue,
      policy_flag: POLICY[reading.policy_flag],
      ip_risk: RISK[reading.ip_risk],
      copy_risk: RISK[reading.copy_risk],
      complexity: reading.complexity,
      error: null,
    };
  }

  /** Staff button: reads the images again, or reads them for the first time. */
  async reanalyse(leadId: string, actorId: string) {
    const config = await this.ai.config();
    if (!this.ai.hasKey(config)) throw new BadRequestException('Add the AI key in Settings, Bot AI first.');
    const lead = await this.prisma.lead.findUnique({ where: { id: leadId }, select: { language: true, brief: { select: { id: true } } } });
    if (!lead) throw new NotFoundException('Lead not found.');
    if (lead.brief) await this.prisma.designReport.deleteMany({ where: { brief_id: lead.brief.id } });
    const reports = await this.analysePending(leadId, lead.language);
    if (!reports.length) throw new BadRequestException('The client has not sent any images yet.');
    await this.audit.record({ actorId, action: 'design.reanalysed', entityType: 'lead', entityId: leadId, details: { images: reports.length } });
    return this.list(leadId);
  }

  /** True when every client image has been read and nothing risky is left. */
  async cleared(leadId: string) {
    const [reports, pending] = await Promise.all([this.list(leadId), this.pending(leadId)]);
    return pending.length === 0 && reports.every(reportCleared);
  }

  /** The reference image of a report, for the production team. */
  async reportImage(reportId: string) {
    const report = await this.prisma.designReport.findUnique({ where: { id: reportId }, include: { brief: { select: { lead_id: true } } } });
    if (!report || report.message_id === null || report.attachment_index === null) throw new NotFoundException('Image not found.');
    const message = await this.prisma.leadMessage.findUnique({ where: { id: report.message_id }, select: { attachments: true } });
    const file = (message?.attachments as { file_id?: string; media_id?: string }[] | undefined)?.[report.attachment_index];
    if (!file) throw new NotFoundException('Image not found.');
    return { lead_id: report.brief.lead_id, ...(await this.load(report.brief.lead_id, { message_id: report.message_id, index: report.attachment_index, file_id: file.file_id, media_id: file.media_id })) };
  }

  async list(leadId: string) {
    return this.prisma.designReport.findMany({
      where: { brief: { lead_id: leadId } },
      orderBy: { created_at: 'asc' },
    });
  }

  /** Staff corrections. Changing a risk or the policy flag is for the super admin only. */
  async update(id: string, patch: DesignReportPatch, actor: { id: string; role: string }) {
    const report = await this.prisma.designReport.findUnique({ where: { id }, include: { brief: { select: { lead_id: true } } } });
    if (!report) throw new NotFoundException('Report not found.');
    const touchesRisk = patch.ip_risk !== undefined || patch.copy_risk !== undefined || patch.policy_flag !== undefined;
    if (touchesRisk && actor.role !== 'SUPER_ADMIN') throw new BadRequestException('Only the super admin can change risk or policy.');
    const { ip_risk, copy_risk, policy_flag, ...reading } = patch;
    const current = (report.report_json ?? {}) as Record<string, unknown>;
    const next = { ...current, ...Object.fromEntries(Object.entries(reading).filter(([, value]) => value !== undefined)) };
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.designReport.update({
        where: { id },
        data: {
          report_json: next as Prisma.InputJsonValue,
          complexity: reading.complexity ?? report.complexity,
          ip_risk: ip_risk ? RISK[ip_risk] : undefined,
          copy_risk: copy_risk ? RISK[copy_risk] : undefined,
          policy_flag: policy_flag ? POLICY[policy_flag] : undefined,
          reviewed_by: actor.id,
          reviewed_at: new Date(),
        },
      });
      await this.audit.record(
        {
          actorId: actor.id,
          action: touchesRisk ? 'design.risk_changed' : 'design.report_edited',
          entityType: 'lead',
          entityId: report.brief.lead_id,
          details: { report: id, fields: Object.keys(patch) },
        },
        tx,
      );
      return row;
    });
    return { lead_id: report.brief.lead_id, report: updated };
  }

  /** Short version for the bot prompt. */
  promptSummary(reports: ReportRow[], newIds: Set<string>) {
    if (!reports.length) return 'none yet';
    return JSON.stringify(
      reports.map((report) => {
        const reading = report.report_json as Partial<DesignReading>;
        return report.error
          ? { image: 'could not be read', new_this_turn: newIds.has(report.id) }
          : {
              new_this_turn: newIds.has(report.id),
              plain_reading: reading.plain_reading,
              style: reading.style,
              subjects: reading.subjects,
              framing: reading.framing,
              background: reading.background,
              complexity: report.complexity,
              photo_quality: reading.photo_quality,
              suggested_tier: reading.suggested_tier,
            };
      }),
    );
  }
}

export interface DesignReportPatch {
  style?: string | null;
  subjects?: string[];
  subject_count?: number;
  framing?: 'headshot' | 'half_body' | 'full_body' | null;
  background?: 'none' | 'simple' | 'detailed' | null;
  complexity?: number;
  photo_quality?: 'good' | 'ok' | 'poor';
  suggested_tier?: 'basic' | 'standard' | 'premium';
  suggested_days?: number | null;
  notes?: string;
  plain_reading?: string;
  ip_risk?: 'none' | 'low' | 'medium' | 'high';
  copy_risk?: 'none' | 'low' | 'medium' | 'high';
  policy_flag?: 'clear' | 'review' | 'blocked';
}
