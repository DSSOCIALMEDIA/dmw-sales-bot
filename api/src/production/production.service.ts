import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { LeadStage, PaymentStatus, Prisma, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { AuditService } from '../audit/audit.service';
import { GrowthService } from '../growth/growth.service';
import { botText } from '../bot/bot-rules';
import { BotService, portalLink } from '../bot/bot.service';
import { missingFields } from '../bot/scoring';
import { RealtimeGateway } from '../channels/realtime.gateway';
import { reportCleared } from '../design-analyst/design-analyst.service';
import { imageType } from '../leads/leads.service';
import { PrismaService } from '../prisma/prisma.service';
import { formatMoney } from '../quotes/quote-math';
import {
  artistScores,
  canCheck,
  evaluateGate,
  finalName,
  Gate,
  GATE_FAIL_POINTS,
  GATES,
  imageInfo,
  resolutionOk,
  REVISIONS_INCLUDED,
  revisionAllowed,
} from './production-rules';

export interface Actor {
  id: string;
  role: Role;
}

export interface UploadParts {
  preview?: { buffer: Buffer; originalname: string };
  original?: { buffer: Buffer; originalname: string };
  jpg?: { buffer: Buffer; originalname: string };
  source?: { buffer: Buffer; originalname: string };
}

type Kind = 'sketch' | 'colour' | 'final';
const KIND_LABEL: Record<Kind, string> = { sketch: 'sketch', colour: 'colour version', final: 'final artwork' };
const GATE_FOR: Record<Kind, Gate> = { sketch: 2, colour: 3, final: 4 };
const NEXT_STEP: Record<string, string> = { sketch: 'colour', colour: 'final' };
const ORDER_INCLUDE = {
  lead: { select: { id: true, name: true, stage: true, language: true, assigned_seller_id: true } },
  quote: { include: { payments: { select: { status: true, amount: true } } } },
  pm: { select: { id: true, name: true } },
  artist: { select: { id: true, name: true } },
  files: { orderBy: { created_at: 'desc' } },
  qc_checks: { orderBy: { created_at: 'desc' }, include: { checker: { select: { name: true } } } },
} satisfies Prisma.OrderInclude;
type OrderRow = Prisma.OrderGetPayload<{ include: typeof ORDER_INCLUDE }>;

const MAX_PREVIEW = 2 * 1024 * 1024;
const MAX_FILE = 25 * 1024 * 1024;

/**
 * Production after booking (PDF sections 5 and 12): artist assignment, uploads, the four QC
 * gates, client approvals on the quote page, and delivery once the order is fully paid.
 */
@Injectable()
export class ProductionService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ProductionService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly bot: BotService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeGateway,
    private readonly growth: GrowthService,
  ) {}

  onApplicationBootstrap() {
    // Artist deadline risk goes to the super admin the same day.
    this.timer = setInterval(() => void this.deadlineAlerts().catch(() => undefined), Number(process.env.PRODUCTION_TICK_MS ?? 15 * 60_000));
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  private paid(order: { quote: { payments: { status: PaymentStatus; amount: Prisma.Decimal }[] } }) {
    return order.quote.payments.filter((p) => p.status === PaymentStatus.VERIFIED).reduce((sum, p) => sum + Number(p.amount), 0);
  }

  balance(order: { quote: { total: Prisma.Decimal; payments: { status: PaymentStatus; amount: Prisma.Decimal }[] } }) {
    return Math.max(0, Math.round((Number(order.quote.total) - this.paid(order)) * 100) / 100);
  }

  private async load(orderId: string) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, include: ORDER_INCLUDE });
    if (!order) throw new NotFoundException('Order not found.');
    return order;
  }

  /** Artists see only their own orders. */
  private allowed(order: { artist_id: string | null }, actor: Actor) {
    if (actor.role === Role.ARTIST && order.artist_id !== actor.id) throw new NotFoundException('Order not found.');
  }

  async list(actor: Actor) {
    const orders = await this.prisma.order.findMany({
      where: actor.role === Role.ARTIST ? { artist_id: actor.id } : {},
      orderBy: { created_at: 'desc' },
      take: 200,
      include: ORDER_INCLUDE,
    });
    return orders.map((order) => this.summary(order));
  }

  private summary(order: OrderRow) {
    const latest = order.files[0];
    return {
      id: order.id,
      lead_id: order.lead_id,
      client: order.lead.name,
      stage: order.lead.stage,
      step: order.step,
      summary: order.quote.summary,
      delivery_date: order.quote.delivery_date,
      pm: order.pm,
      artist: order.artist,
      qc_points: order.qc_points,
      latest_file: latest ? { kind: latest.kind, version: latest.version, status: latest.status } : null,
      balance: this.balance(order),
      currency: order.quote.currency,
      created_at: order.created_at,
      late: Boolean(order.quote.delivery_date && !order.delivered_at && order.quote.delivery_date.getTime() < Date.now()),
    };
  }

  async detail(orderId: string, actor: Actor) {
    const order = await this.load(orderId);
    this.allowed(order, actor);
    const [brief, reports] = await Promise.all([
      this.prisma.brief.findUnique({ where: { lead_id: order.lead_id } }),
      this.prisma.designReport.findMany({ where: { brief: { lead_id: order.lead_id } }, orderBy: { created_at: 'asc' } }),
    ]);
    const gate = this.currentGate(order);
    return {
      ...this.summary(order),
      quote: {
        summary: order.quote.summary,
        lines: order.quote.line_items_json,
        total: Number(order.quote.total),
        currency: order.quote.currency,
        size_format: order.quote.size_format,
        license: order.quote.license,
        source_file: Boolean((order.quote.inputs_json as { source_file?: boolean }).source_file),
      },
      brief: brief && {
        art_type: brief.art_type, purpose: brief.purpose, style: brief.style, recipient: brief.recipient,
        occasion: brief.occasion, deadline: brief.deadline, notes: brief.notes,
      },
      references: reports.map((r) => ({ id: r.id, reading: r.report_json, ip_risk: r.ip_risk, policy_flag: r.policy_flag })),
      files: order.files.map((file) => ({ ...file, has_original: Boolean(file.original_file_id), has_jpg: Boolean(file.jpg_file_id), has_source: Boolean(file.source_file_id) })),
      checks: order.qc_checks,
      revisions: { sketch: { used: order.sketch_revisions, included: REVISIONS_INCLUDED.sketch }, colour: { used: order.colour_revisions, included: REVISIONS_INCLUDED.colour } },
      late_reason: order.late_reason,
      gate: gate && { gate, title: GATES[gate].title, can_check: canCheck(gate, actor.role), ...(await this.autoChecks(order, gate)), items: GATES[gate].items },
      can_upload: this.uploadKind(order),
      can_assign: actor.role === Role.SUPER_ADMIN || actor.role === Role.PM,
    };
  }

  /** The gate waiting for a person, if any. */
  private currentGate(order: OrderRow): Gate | null {
    if (order.step === 'brief') return 1;
    const kind = order.step as Kind;
    const latest = order.files.find((file) => file.kind === kind);
    return latest?.status === 'PENDING_QC' ? GATE_FOR[kind] : null;
  }

  /** What the artist can upload now: the current step, when nothing is waiting. */
  private uploadKind(order: OrderRow): Kind | null {
    if (!['sketch', 'colour', 'final'].includes(order.step)) return null;
    const kind = order.step as Kind;
    const latest = order.files.find((file) => file.kind === kind);
    return !latest || ['QC_FAILED', 'REVISION_REQUESTED'].includes(latest.status) ? kind : null;
  }

  private async autoChecks(order: OrderRow, gate: Gate): Promise<{ auto: Record<string, { ok: boolean; detail?: string }> }> {
    if (gate === 1) {
      const facts = await this.bot.facts(order.lead_id);
      const reports = await this.prisma.designReport.findMany({ where: { brief: { lead_id: order.lead_id } } });
      const brief = await this.prisma.brief.findUnique({ where: { lead_id: order.lead_id } });
      const refs = reports.length > 0 || (Array.isArray(brief?.references) && brief.references.length > 0);
      const missing = missingFields({
        art_type: brief?.art_type, purpose: brief?.purpose, style: brief?.style, deadline: brief?.deadline,
        budget_tier: brief?.budget_tier, budget_amount: brief?.budget_amount ? Number(brief.budget_amount) : null, has_references: refs,
      });
      const ipOpen = await this.prisma.handover.count({ where: { lead_id: order.lead_id, kind: 'ip', closed_at: null } });
      return {
        auto: {
          six_answers: { ok: missing.length === 0, detail: missing.length ? `Missing: ${missing.join(', ')}` : undefined },
          references_clear: { ok: refs && reports.every(reportCleared), detail: refs ? undefined : 'No reference yet' },
          no_ip_flag: { ok: ipOpen === 0 && reports.every((r) => r.ip_risk !== 'MEDIUM' && r.ip_risk !== 'HIGH') },
          terms_agreed: { ok: facts.termsAgreed },
          payment_confirmed: { ok: facts.paymentVerified },
        },
      };
    }
    const kind = order.step as Kind;
    const file = order.files.find((f) => f.kind === kind);
    if (gate === 2 || gate === 3) {
      return {
        auto: {
          watermark: { ok: Boolean(file?.preview_file_id), detail: file?.preview_file_id ? undefined : 'No preview' },
          revision_counter: { ok: true, detail: `${order.sketch_revisions} of ${REVISIONS_INCLUDED.sketch} sketch revisions used` },
        },
      };
    }
    const meta = (file?.meta_json ?? {}) as { png?: ReturnType<typeof imageInfo>; jpg?: ReturnType<typeof imageInfo> };
    const bought = Boolean((order.quote.inputs_json as { source_file?: boolean }).source_file);
    const late = Boolean(order.quote.delivery_date && order.quote.delivery_date.getTime() < Date.now());
    const png = meta.png;
    return {
      auto: {
        resolution: { ok: Boolean(png && resolutionOk(png)), detail: png ? `${png.width} x ${png.height} px, ${png.dpi ?? 'no'} DPI` : 'No PNG' },
        colour_mode: { ok: Boolean(png?.rgb && meta.jpg?.rgb), detail: png?.rgb && meta.jpg?.rgb ? 'RGB' : 'Not RGB, or a file is missing' },
        png_and_jpg: { ok: Boolean(file?.original_file_id && file.jpg_file_id) },
        source_if_bought: { ok: bought ? Boolean(file?.source_file_id) : !file?.source_file_id, detail: bought ? 'Source file was bought' : 'Source file not bought' },
        naming: { ok: true, detail: finalName(order.id, order.lead.name, 'png') },
        late_reason: { ok: !late || Boolean(order.late_reason?.trim()), detail: late ? 'Late: a reason is needed' : 'On time' },
      },
    };
  }

  async assign(orderId: string, input: { pm_id?: string | null; artist_id?: string | null }, actor: Actor) {
    const order = await this.load(orderId);
    for (const [id, role] of [[input.pm_id, Role.PM], [input.artist_id, Role.ARTIST]] as const) {
      if (!id) continue;
      const user = await this.prisma.user.findFirst({ where: { id, is_active: true, role: role === Role.PM ? { in: [Role.PM, Role.SUPER_ADMIN] } : role } });
      if (!user) throw new BadRequestException(role === Role.PM ? 'Choose an active project manager.' : 'Choose an active artist.');
    }
    await this.prisma.order.update({ where: { id: orderId }, data: { pm_id: input.pm_id ?? undefined, artist_id: input.artist_id ?? undefined } });
    await this.audit.record({ actorId: actor.id, action: 'order.assigned', entityType: 'lead', entityId: order.lead_id, details: { order: orderId, pm: input.pm_id, artist: input.artist_id } });
    this.realtime.leadChanged(order.lead_id);
    return this.detail(orderId, actor);
  }

  async setLateReason(orderId: string, reason: string, actor: Actor) {
    const order = await this.load(orderId);
    await this.prisma.order.update({ where: { id: orderId }, data: { late_reason: reason } });
    await this.audit.record({ actorId: actor.id, action: 'order.late_reason', entityType: 'lead', entityId: order.lead_id, details: { order: orderId, reason } });
    return this.detail(orderId, actor);
  }

  async people() {
    return this.prisma.user.findMany({
      where: { is_active: true, role: { in: [Role.PM, Role.ARTIST, Role.SUPER_ADMIN] } },
      select: { id: true, name: true, role: true },
      orderBy: { name: 'asc' },
    });
  }

  private async storeFile(leadId: string, part: { buffer: Buffer; originalname: string }, mime: string, tx: Prisma.TransactionClient) {
    const id = randomUUID();
    await tx.leadFile.create({ data: { id, lead_id: leadId, filename: part.originalname.slice(0, 120), mime_type: mime, size: part.buffer.length, data: new Uint8Array(part.buffer) } });
    return id;
  }

  /** The artist uploads a sketch, colour version or final files. Nothing reaches the client before QC. */
  async upload(orderId: string, kind: Kind, parts: UploadParts, actor: Actor) {
    const order = await this.load(orderId);
    this.allowed(order, actor);
    if (actor.role === Role.ARTIST && order.artist_id !== actor.id) throw new ForbiddenException('This order is not assigned to you.');
    if (this.uploadKind(order) !== kind) throw new ConflictException(`Now is not the time for a ${KIND_LABEL[kind]} upload.`);
    const preview = parts.preview;
    if (!preview || imageType(preview.buffer) !== 'image/jpeg' || preview.buffer.length > MAX_PREVIEW) {
      throw new BadRequestException('The watermarked preview is missing. Upload again from the QC page.');
    }
    const meta: Record<string, unknown> = {};
    if (kind === 'final') {
      if (!parts.original || imageType(parts.original.buffer) !== 'image/png') throw new BadRequestException('Add the final PNG file.');
      if (!parts.jpg || imageType(parts.jpg.buffer) !== 'image/jpeg') throw new BadRequestException('Add the final JPG file.');
      meta.png = imageInfo(parts.original.buffer);
      meta.jpg = imageInfo(parts.jpg.buffer);
    } else if (parts.original && !imageType(parts.original.buffer)) {
      throw new BadRequestException('The working file must be JPG, PNG or WebP.');
    }
    for (const part of [parts.original, parts.jpg, parts.source]) {
      if (part && part.buffer.length > MAX_FILE) throw new BadRequestException('Each file can be at most 25 MB.');
    }
    const version = order.files.filter((file) => file.kind === kind).length + 1;
    await this.prisma.$transaction(async (tx) => {
      const previewId = await this.storeFile(order.lead_id, preview, 'image/jpeg', tx);
      const originalId = parts.original ? await this.storeFile(order.lead_id, parts.original, imageType(parts.original.buffer) ?? 'image/png', tx) : null;
      const jpgId = parts.jpg ? await this.storeFile(order.lead_id, parts.jpg, 'image/jpeg', tx) : null;
      const sourceId = parts.source ? await this.storeFile(order.lead_id, parts.source, 'application/octet-stream', tx) : null;
      await tx.orderFile.create({
        data: {
          order_id: orderId, kind, version, preview_file_id: previewId, original_file_id: originalId, jpg_file_id: jpgId,
          source_file_id: sourceId, meta_json: meta as Prisma.InputJsonValue, uploaded_by: actor.id,
        },
      });
      await this.audit.record({ actorId: actor.id, action: 'order.file_uploaded', entityType: 'lead', entityId: order.lead_id, details: { order: orderId, kind, version } }, tx);
    });
    if (kind === 'final' && order.lead.stage === LeadStage.IN_PRODUCTION) {
      await this.bot.moveStage(order.lead_id, LeadStage.IN_PRODUCTION, LeadStage.QC, {}, actor.id);
    }
    this.realtime.leadChanged(order.lead_id);
    return this.detail(orderId, actor);
  }

  /** A person runs the current gate. A fail goes back to the artist with notes and costs QC points. */
  async check(orderId: string, gate: Gate, input: { pass: boolean; ticked: Record<string, boolean>; notes?: string }, actor: Actor) {
    const order = await this.load(orderId);
    if (!canCheck(gate, actor.role)) throw new ForbiddenException(gate <= 2 ? 'Only the PM or super admin checks this gate.' : 'Only the super admin checks this gate.');
    if (this.currentGate(order) !== gate) throw new ConflictException('This gate is not waiting for a check.');
    const result = evaluateGate(gate, (await this.autoChecks(order, gate)).auto, input.ticked);
    if (input.pass && !result.passed) {
      throw new BadRequestException(`Not every item is true: ${result.items.filter((item) => !item.ok).map((item) => item.label).join('; ')}`);
    }
    if (!input.pass && !input.notes?.trim()) throw new BadRequestException('Write what the artist must fix.');
    const kind = gate === 1 ? null : (order.step as Kind);
    const file = kind ? order.files.find((f) => f.kind === kind) : null;
    await this.prisma.$transaction(async (tx) => {
      await tx.qcCheck.create({
        data: { order_id: orderId, gate, checklist_json: result.items as unknown as Prisma.InputJsonValue, passed: input.pass, checked_by: actor.id, notes: input.notes?.trim() || null },
      });
      if (!input.pass) {
        if (file) await tx.orderFile.update({ where: { id: file.id }, data: { status: 'QC_FAILED' } });
        await tx.order.update({ where: { id: orderId }, data: { qc_points: { decrement: gate === 1 ? 0 : GATE_FAIL_POINTS } } });
      } else if (gate === 1) {
        await tx.order.update({ where: { id: orderId }, data: { step: 'sketch' } });
      } else if (gate === 4) {
        await tx.orderFile.update({ where: { id: file!.id }, data: { status: 'APPROVED', decided_by: actor.id, decided_at: new Date() } });
      } else {
        await tx.orderFile.update({ where: { id: file!.id }, data: { status: 'AWAITING_CLIENT' } });
      }
      await this.audit.record(
        { actorId: actor.id, action: input.pass ? 'qc.passed' : 'qc.failed', entityType: 'lead', entityId: order.lead_id, details: { order: orderId, gate, notes: input.notes } },
        tx,
      );
    });
    if (input.pass) await this.afterPass(order, gate, actor);
    this.realtime.leadChanged(order.lead_id);
    return this.detail(orderId, actor);
  }

  private async afterPass(order: OrderRow, gate: Gate, actor: Actor) {
    const link = portalLink(order.quote.public_token ?? '');
    if (gate === 1 && order.lead.stage === LeadStage.BOOKED) {
      const error = await this.bot.moveStage(order.lead_id, LeadStage.BOOKED, LeadStage.IN_PRODUCTION, {}, actor.id);
      if (error) this.logger.warn(`Gate 1 passed but stage not moved: ${error}`);
    }
    if (gate === 2 || gate === 3) {
      const kind = gate === 2 ? 'sketch' : 'colour';
      await this.bot.sendSystemMessage(order.lead_id, botText('preview_ready', order.lead.language, { kind: KIND_LABEL[kind], link }));
    }
    if (gate === 4) await this.deliverIfPaid(order.id, actor.id);
  }

  /** Full files only after full payment and gate 4 (golden rule: watermark until paid). */
  async deliverIfPaid(orderId: string, actorId: string | null) {
    const order = await this.load(orderId);
    const final = order.files.find((file) => file.kind === 'final' && file.status === 'APPROVED');
    if (!final || order.delivered_at) return;
    const balance = this.balance(order);
    const link = portalLink(order.quote.public_token ?? '');
    if (balance > 0) {
      await this.bot.sendSystemMessage(order.lead_id, botText('final_pay_balance', order.lead.language, { balance: formatMoney(balance, order.quote.currency), link }));
      return;
    }
    await this.prisma.order.update({ where: { id: orderId }, data: { step: 'delivered', delivered_at: new Date() } });
    if (order.lead.stage === LeadStage.IN_PRODUCTION) await this.bot.moveStage(order.lead_id, LeadStage.IN_PRODUCTION, LeadStage.QC, {}, actorId);
    const error = await this.bot.moveStage(order.lead_id, LeadStage.QC, LeadStage.DELIVERED, {}, actorId);
    if (error) this.logger.warn(`Delivered but stage not moved: ${error}`);
    await this.audit.record({ actorId, action: 'order.delivered', entityType: 'lead', entityId: order.lead_id, details: { order: orderId } });
    await this.bot.sendSystemMessage(order.lead_id, botText('delivered', order.lead.language, { link }));
    // A birthday or anniversary from the brief is saved, so we can remind the client next year.
    await this.growth.onDelivered(orderId).catch((error: unknown) => this.logger.warn(`Occasion not saved: ${error instanceof Error ? error.message : 'unknown'}`));
    this.realtime.leadChanged(order.lead_id);
  }

  /** After a verified payment (for example the balance of a 50/50 order). */
  async onPaymentVerified(quoteId: string) {
    const order = await this.prisma.order.findUnique({ where: { quote_id: quoteId }, select: { id: true } });
    if (order) await this.deliverIfPaid(order.id, null);
  }

  private async orderByToken(token: string) {
    const quote = await this.prisma.quote.findUnique({ where: { public_token: token }, select: { order: { select: { id: true } } } });
    if (!quote?.order) throw new NotFoundException('No order for this link yet.');
    return this.load(quote.order.id);
  }

  /** What the client sees on the quote page once the order is booked. Never internal notes. */
  async portalView(quoteId: string) {
    const ref = await this.prisma.order.findUnique({ where: { quote_id: quoteId }, select: { id: true } });
    if (!ref) return null;
    const order = await this.load(ref.id);
    const visible = order.files.filter((file) => ['AWAITING_CLIENT', 'APPROVED', 'REVISION_REQUESTED'].includes(file.status));
    const delivered = Boolean(order.delivered_at);
    const final = order.files.find((file) => file.kind === 'final' && file.status === 'APPROVED');
    return {
      step: order.step,
      balance: this.balance(order),
      delivered_at: order.delivered_at,
      accepted_at: order.accepted_at,
      revisions: { sketch: { used: order.sketch_revisions, included: REVISIONS_INCLUDED.sketch }, colour: { used: order.colour_revisions, included: REVISIONS_INCLUDED.colour } },
      files: visible.map((file) => ({ id: file.id, kind: file.kind, version: file.version, status: file.status, client_note: file.kind === 'final' ? null : file.client_note, decided_by: file.decided_by === 'client' || file.decided_by === 'silence' ? file.decided_by : null })),
      downloads:
        delivered && final
          ? [
              { type: 'png', name: finalName(order.id, order.lead.name, 'png') },
              { type: 'jpg', name: finalName(order.id, order.lead.name, 'jpg') },
              ...(final.source_file_id ? [{ type: 'source', name: finalName(order.id, order.lead.name, 'psd') }] : []),
            ]
          : [],
      final_file_id: final?.id ?? null,
    };
  }

  async portalPreview(token: string, fileId: string) {
    const order = await this.orderByToken(token);
    const file = order.files.find((f) => f.id === fileId);
    if (!file?.preview_file_id || !['AWAITING_CLIENT', 'APPROVED', 'REVISION_REQUESTED'].includes(file.status)) throw new NotFoundException('Preview not found.');
    return this.fileData(file.preview_file_id);
  }

  async portalDownload(token: string, type: 'png' | 'jpg' | 'source') {
    const order = await this.orderByToken(token);
    const final = order.files.find((f) => f.kind === 'final' && f.status === 'APPROVED');
    if (!order.delivered_at || !final || this.balance(order) > 0) throw new ForbiddenException('The full file is available after full payment and the final check.');
    const id = type === 'png' ? final.original_file_id : type === 'jpg' ? final.jpg_file_id : final.source_file_id;
    if (!id) throw new NotFoundException('File not found.');
    const data = await this.fileData(id);
    await this.audit.record({ actorId: null, action: 'order.downloaded', entityType: 'lead', entityId: order.lead_id, details: { type } });
    return { ...data, filename: finalName(order.id, order.lead.name, type === 'source' ? 'psd' : type) };
  }

  /** Approve or request a revision from the quote page. */
  async decide(token: string, fileId: string, approve: boolean, note: string | undefined) {
    const order = await this.orderByToken(token);
    const file = order.files.find((f) => f.id === fileId);
    if (!file || file.status !== 'AWAITING_CLIENT' || file.kind === 'final') throw new ConflictException('This preview is not waiting for your answer.');
    const kind = file.kind as 'sketch' | 'colour';
    if (approve) {
      await this.approve(order, file.id, kind, 'client');
    } else {
      const used = kind === 'sketch' ? order.sketch_revisions : order.colour_revisions;
      if (!revisionAllowed(kind, used)) {
        throw new ConflictException('The included revisions are used. Please write in the chat and the team will quote the change.');
      }
      if (!note?.trim()) throw new BadRequestException('Please write what you would like to change.');
      await this.prisma.$transaction(async (tx) => {
        await tx.orderFile.update({ where: { id: file.id }, data: { status: 'REVISION_REQUESTED', client_note: note.trim(), decided_by: 'client', decided_at: new Date() } });
        await tx.order.update({ where: { id: order.id }, data: kind === 'sketch' ? { sketch_revisions: { increment: 1 } } : { colour_revisions: { increment: 1 } } });
        await this.audit.record({ actorId: null, action: 'order.revision_requested', entityType: 'lead', entityId: order.lead_id, details: { order: order.id, kind, note: note.trim() } }, tx);
      });
    }
    await this.stopReminders(order.lead_id);
    this.realtime.leadChanged(order.lead_id);
  }

  private async approve(order: OrderRow, fileId: string, kind: 'sketch' | 'colour', by: 'client' | 'silence') {
    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.orderFile.updateMany({ where: { id: fileId, status: 'AWAITING_CLIENT' }, data: { status: 'APPROVED', decided_by: by, decided_at: new Date() } });
      if (!moved.count) throw new ConflictException('This preview is already answered.');
      await tx.order.update({ where: { id: order.id }, data: { step: NEXT_STEP[kind] } });
      await this.audit.record({ actorId: null, action: by === 'client' ? 'order.approved' : 'order.approved_by_silence', entityType: 'lead', entityId: order.lead_id, details: { order: order.id, kind } }, tx);
    });
    await this.bot.sendSystemMessage(order.lead_id, botText(by === 'client' ? 'approved_thanks' : 'auto_approved', order.lead.language, { kind: KIND_LABEL[kind] }));
  }

  /** 48 hours of silence after 3 reminders counts as approved (policy). Called by the follow-up engine. */
  async autoApprove(leadId: string) {
    const file = await this.prisma.orderFile.findFirst({ where: { status: 'AWAITING_CLIENT', kind: { in: ['sketch', 'colour'] }, order: { lead_id: leadId } }, select: { id: true, order_id: true, kind: true } });
    if (!file) return false;
    await this.approve(await this.load(file.order_id), file.id, file.kind as 'sketch' | 'colour', 'silence');
    this.realtime.leadChanged(leadId);
    return true;
  }

  /** The preview the client still has to answer, if any (used by follow-ups). */
  async awaiting(leadId: string) {
    return this.prisma.orderFile.findFirst({ where: { status: 'AWAITING_CLIENT', order: { lead_id: leadId } }, select: { kind: true } });
  }

  private async stopReminders(leadId: string) {
    await this.prisma.followup.updateMany({ where: { lead_id: leadId, sent_at: null, cancelled_at: null }, data: { cancelled_at: new Date(), cancel_reason: 'The client answered on the quote page' } });
  }

  /** The client accepts delivery. A partner commission is released only now. */
  async accept(token: string) {
    const order = await this.orderByToken(token);
    if (!order.delivered_at) throw new ConflictException('The order is not delivered yet.');
    if (order.accepted_at) return;
    await this.prisma.order.update({
      where: { id: order.id },
      data: { accepted_at: new Date(), step: 'accepted', commission_released_at: order.partner_commission ? new Date() : null },
    });
    await this.audit.record({ actorId: null, action: 'order.accepted', entityType: 'lead', entityId: order.lead_id, details: { order: order.id, commission_released: Boolean(order.partner_commission) } });
    this.realtime.leadChanged(order.lead_id);
  }

  async staffFile(orderId: string, fileId: string, part: 'preview' | 'original' | 'jpg' | 'source', actor: Actor) {
    const order = await this.load(orderId);
    this.allowed(order, actor);
    const file = order.files.find((f) => f.id === fileId);
    const id = file && { preview: file.preview_file_id, original: file.original_file_id, jpg: file.jpg_file_id, source: file.source_file_id }[part];
    if (!id) throw new NotFoundException('File not found.');
    return this.fileData(id);
  }

  async reportOrder(orderId: string, actor: Actor) {
    const order = await this.load(orderId);
    this.allowed(order, actor);
    return order.lead_id;
  }

  private async fileData(id: string) {
    const file = await this.prisma.leadFile.findUnique({ where: { id } });
    if (!file) throw new NotFoundException('File not found.');
    return { mime_type: file.mime_type, data: Buffer.from(file.data), filename: file.filename };
  }

  /** Monthly artist averages. Under 80 is reviewed by the super admin. */
  async scores() {
    const since = new Date();
    since.setUTCDate(1);
    since.setUTCHours(0, 0, 0, 0);
    const orders = await this.prisma.order.findMany({
      where: { artist_id: { not: null }, OR: [{ created_at: { gte: since } }, { delivered_at: { gte: since } }] },
      select: { artist_id: true, qc_points: true },
    });
    const users = await this.prisma.user.findMany({ where: { role: Role.ARTIST }, select: { id: true, name: true } });
    return artistScores(orders).map((row) => ({ ...row, name: users.find((u) => u.id === row.artist_id)?.name ?? 'Artist' }));
  }

  private async deadlineAlerts() {
    const soon = new Date(Date.now() + 24 * 3_600_000);
    const orders = await this.prisma.order.findMany({
      where: { delivered_at: null, deadline_alerted_at: null, quote: { delivery_date: { lt: soon } }, NOT: { files: { some: { kind: 'final', status: 'APPROVED' } } } },
      include: { lead: true, quote: true },
      take: 50,
    });
    for (const order of orders) {
      await this.prisma.order.update({ where: { id: order.id }, data: { deadline_alerted_at: new Date() } });
      await this.bot.openHandover(order.lead, 'deadline', `Delivery date ${order.quote.delivery_date?.toISOString().slice(0, 10)} is close and the final is not approved. Order ${order.id}`);
    }
  }
}
