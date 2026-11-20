import { JwtService } from '@nestjs/jwt';
import { OnGatewayConnection, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { Role } from '@prisma/client';
import { Server, Socket } from 'socket.io';
import { TokenPayload } from '../auth/auth.guards';
import { env } from '../common/env';
import { PrismaService } from '../prisma/prisma.service';

const INBOX_ROOM = 'inbox';
const visitorRoom = (leadId: string) => `visitor:${leadId}`;

/** Website visitors get their own key, so their token never opens the dashboard. */
export const visitorSecret = () => `${env.JWT_SECRET}:visitor`;

/** Sends only "this lead changed". The client then loads what its role may see. */
@WebSocketGateway({
  cors: { origin: env.CORS_ORIGIN.split(',').map((origin) => origin.trim()) },
})
export class RealtimeGateway implements OnGatewayConnection {
  @WebSocketServer() private server?: Server;

  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async handleConnection(socket: Socket) {
    try {
      const visitorToken = (socket.handshake.auth as { visitor_token?: string }).visitor_token;
      if (visitorToken) {
        const visitor = await this.jwt.verifyAsync<{ lead: string; typ: string }>(visitorToken, { secret: visitorSecret() });
        if (visitor.typ !== 'visitor') throw new Error('denied');
        await socket.join(visitorRoom(visitor.lead));
        return;
      }
      const token = (socket.handshake.auth as { token?: string }).token ?? '';
      const payload = await this.jwt.verifyAsync<TokenPayload>(token);
      const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
      const allowed = user?.role === Role.SUPER_ADMIN || user?.role === Role.SELLER;
      if (!user?.is_active || user.token_version !== payload.ver || !allowed) throw new Error('denied');
      await socket.join(INBOX_ROOM);
    } catch {
      socket.disconnect(true);
    }
  }

  leadChanged(leadId: string) {
    this.server?.to(INBOX_ROOM).emit('lead.changed', { lead_id: leadId });
    this.server?.to(visitorRoom(leadId)).emit('chat.changed');
  }
}
