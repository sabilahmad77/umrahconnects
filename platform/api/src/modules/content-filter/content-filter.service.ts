import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { requireId } from '../../common/tenant-scope';
import { findBlockedTerm, normalizeText } from './normalize';

interface Moderator {
  sub: string;
  email?: string | null;
}

const TERM_SELECT = { id: true, term: true, createdAt: true } as const;

/** Refuses posts, comments, group discussions and polls, and profile text that contain a term moderators have blocked. */
@Injectable()
export class ContentFilterService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Throws 400 CONTENT_NOT_ALLOWED naming the word, so the author can edit and try again. */
  async assertAllowed(...texts: string[]) {
    if (!texts.some((t) => t.trim())) return;
    // Read on every write: the list is short, and a moderator's change applies at once on every server.
    const terms = await this.prisma.blockedTerm.findMany({ select: { term: true, normalized: true } });
    for (const text of texts) {
      const found = findBlockedTerm(text, terms);
      if (found) {
        throw new BadRequestException({
          code: 'CONTENT_NOT_ALLOWED',
          message: `This was not saved because “${found.term}” is not allowed in the community. Please edit it and try again.`,
        });
      }
    }
  }

  list() {
    return this.prisma.blockedTerm.findMany({ select: TERM_SELECT, orderBy: { normalized: 'asc' } });
  }

  async add(moderator: Moderator, term: string) {
    const normalized = normalizeText(term);
    // One letter or only symbols would refuse ordinary posts, or match nothing.
    if (normalized.length < 2) throw new BadRequestException('Enter a word or phrase of at least two letters');
    try {
      const created = await this.prisma.blockedTerm.create({
        data: { term, normalized, createdBy: moderator.sub },
        select: TERM_SELECT,
      });
      await this.log(moderator, 'CREATE', created);
      return created;
    } catch (e) {
      if ((e as { code?: string })?.code === 'P2002') throw new ConflictException('This word or phrase is already on the list');
      throw e;
    }
  }

  async remove(moderator: Moderator, termId: string) {
    const id = requireId(termId, 'Term');
    const existing = await this.prisma.blockedTerm.findUnique({ where: { id }, select: TERM_SELECT });
    const removed = existing ? await this.prisma.blockedTerm.deleteMany({ where: { id } }) : { count: 0 };
    if (!existing || !removed.count) throw new NotFoundException('Term not found');
    await this.log(moderator, 'DELETE', existing);
    return { id, deleted: true };
  }

  private log(moderator: Moderator, action: 'CREATE' | 'DELETE', term: { id: string; term: string }) {
    return this.audit.log({
      actorId: moderator.sub,
      actorEmail: moderator.email ?? undefined,
      action,
      namespace: 'social',
      resource: 'blocked_term',
      resourceId: term.id,
      metadata: { term: term.term },
    });
  }
}
