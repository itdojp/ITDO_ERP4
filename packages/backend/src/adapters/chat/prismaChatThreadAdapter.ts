import { Prisma } from '@prisma/client';

import type {
  ChatKnowledgeShareSummary,
  ChatKnowledgeShareMessageSummary,
  ChatRootTimelineMessage,
  ChatThreadActor,
  ChatThreadAck,
  ChatThreadAckRequest,
  ChatThreadAttachment,
  ChatThreadMessage,
  ChatThreadRepository,
  ChatReplyTarget,
  ChatThreadSnapshotRepository,
} from '../../application/chat/chatThreadPorts.js';
import {
  chatRoomProjectId,
  ensureChatRoomContentAccess,
  hasActiveChatProject,
} from '../../services/chatRoomAccess.js';
import { prisma } from '../../services/db.js';

const messageSelect = {
  id: true,
  roomId: true,
  messageType: true,
  historicalImport: true,
  parentMessageId: true,
  threadRootId: true,
  userId: true,
  body: true,
  tags: true,
  reactions: true,
  mentions: true,
  mentionsAll: true,
  createdAt: true,
  createdBy: true,
  updatedAt: true,
  updatedBy: true,
  deletedAt: true,
  deletedReason: true,
} satisfies Prisma.ChatMessageSelect;

const ackRequestSelect = {
  id: true,
  messageId: true,
  roomId: true,
  requiredUserIds: true,
  requestedUserIds: true,
  requestedGroupIds: true,
  requestedRoles: true,
  dueAt: true,
  remindIntervalHours: true,
  escalationAfterHours: true,
  escalationUserIds: true,
  escalationGroupIds: true,
  escalationRoles: true,
  templateId: true,
  canceledAt: true,
  canceledBy: true,
  createdAt: true,
  createdBy: true,
} satisfies Prisma.ChatAckRequestSelect;

const ackSelect = {
  id: true,
  requestId: true,
  userId: true,
  ackedAt: true,
} satisfies Prisma.ChatAckSelect;

const attachmentSelect = {
  id: true,
  messageId: true,
  originalName: true,
  mimeType: true,
  sizeBytes: true,
  createdAt: true,
  createdBy: true,
} satisfies Prisma.ChatAttachmentSelect;

const knowledgeShareSummarySelect = {
  id: true,
  chatMessageId: true,
  status: true,
  version: true,
} satisfies Prisma.KnowledgeShareSelect;

type MessageRow = Prisma.ChatMessageGetPayload<{
  select: typeof messageSelect;
}>;
type AckRequestRow = Prisma.ChatAckRequestGetPayload<{
  select: typeof ackRequestSelect;
}>;
type AckRow = Prisma.ChatAckGetPayload<{ select: typeof ackSelect }>;
type AttachmentRow = Prisma.ChatAttachmentGetPayload<{
  select: typeof attachmentSelect;
}>;
type KnowledgeShareSummaryRow = Prisma.KnowledgeShareGetPayload<{
  select: typeof knowledgeShareSummarySelect;
}>;

type MessageRelations = {
  ackRequest: ChatThreadAckRequest | null;
  attachments: ChatThreadAttachment[];
};

function mapAck(row: AckRow): ChatThreadAck {
  return {
    id: row.id,
    requestId: row.requestId,
    userId: row.userId,
    ackedAt: row.ackedAt,
  };
}

function mapAckRequest(
  row: AckRequestRow,
  acks: ChatThreadAck[],
): ChatThreadAckRequest {
  return {
    id: row.id,
    messageId: row.messageId,
    roomId: row.roomId,
    requiredUserIds: row.requiredUserIds,
    requestedUserIds: row.requestedUserIds,
    requestedGroupIds: row.requestedGroupIds,
    requestedRoles: row.requestedRoles,
    dueAt: row.dueAt,
    remindIntervalHours: row.remindIntervalHours,
    escalationAfterHours: row.escalationAfterHours,
    escalationUserIds: row.escalationUserIds,
    escalationGroupIds: row.escalationGroupIds,
    escalationRoles: row.escalationRoles,
    templateId: row.templateId,
    canceledAt: row.canceledAt,
    canceledBy: row.canceledBy,
    createdAt: row.createdAt,
    createdBy: row.createdBy,
    acks,
  };
}

function mapAttachment(row: AttachmentRow): ChatThreadAttachment {
  return {
    id: row.id,
    originalName: row.originalName,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    createdAt: row.createdAt,
    createdBy: row.createdBy,
  };
}

function mapKnowledgeShareSummary(
  row: KnowledgeShareSummaryRow,
): ChatKnowledgeShareSummary | null {
  if (row.status !== 'posted' && row.status !== 'revoked') return null;
  return {
    shareId: row.id,
    status: row.status,
    version: row.version,
    schemaVersion: 1,
  };
}

function mapMessage(
  row: MessageRow,
  relations: MessageRelations,
): ChatThreadMessage {
  const deleted = row.deletedAt !== null;
  return {
    id: row.id,
    roomId: row.roomId,
    messageType: row.messageType,
    historicalImport: row.historicalImport,
    parentMessageId: row.parentMessageId,
    threadRootId: row.threadRootId,
    userId: row.userId,
    body: deleted ? null : row.body,
    tags: deleted ? null : row.tags,
    reactions: deleted ? null : row.reactions,
    mentions: deleted ? null : row.mentions,
    mentionsAll: deleted ? false : row.mentionsAll,
    ackRequest: deleted ? null : relations.ackRequest,
    attachments: deleted ? [] : relations.attachments,
    createdAt: row.createdAt,
    createdBy: row.createdBy,
    updatedAt: row.updatedAt,
    updatedBy: row.updatedBy,
    deletedAt: row.deletedAt,
    deletedReason: row.deletedReason,
  };
}

async function hydrateMessages(
  tx: Prisma.TransactionClient,
  rows: MessageRow[],
): Promise<ChatThreadMessage[]> {
  const visibleMessageIds = rows
    .filter((row) => row.deletedAt === null)
    .map((row) => row.id);
  if (visibleMessageIds.length === 0) {
    return rows.map((row) =>
      mapMessage(row, { ackRequest: null, attachments: [] }),
    );
  }

  // Keep relation loading explicitly batched and sequential. This makes the
  // query budget constant for a page and avoids per-message relation reads.
  const ackRequestRows = await tx.chatAckRequest.findMany({
    where: { messageId: { in: visibleMessageIds } },
    select: ackRequestSelect,
  });
  const ackRows =
    ackRequestRows.length === 0
      ? []
      : await tx.chatAck.findMany({
          where: { requestId: { in: ackRequestRows.map((row) => row.id) } },
          orderBy: [{ requestId: 'asc' }, { ackedAt: 'asc' }, { id: 'asc' }],
          select: ackSelect,
        });
  const attachmentRows = await tx.chatAttachment.findMany({
    where: { messageId: { in: visibleMessageIds }, deletedAt: null },
    orderBy: [{ messageId: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    select: attachmentSelect,
  });
  const acksByRequest = new Map<string, ChatThreadAck[]>();
  for (const ack of ackRows) {
    const list = acksByRequest.get(ack.requestId) ?? [];
    list.push(mapAck(ack));
    acksByRequest.set(ack.requestId, list);
  }
  const ackByMessage = new Map<string, ChatThreadAckRequest>();
  for (const request of ackRequestRows) {
    ackByMessage.set(
      request.messageId,
      mapAckRequest(request, acksByRequest.get(request.id) ?? []),
    );
  }
  const attachmentsByMessage = new Map<string, ChatThreadAttachment[]>();
  for (const attachment of attachmentRows) {
    const list = attachmentsByMessage.get(attachment.messageId) ?? [];
    list.push(mapAttachment(attachment));
    attachmentsByMessage.set(attachment.messageId, list);
  }
  return rows.map((row) =>
    mapMessage(row, {
      ackRequest: ackByMessage.get(row.id) ?? null,
      attachments: attachmentsByMessage.get(row.id) ?? [],
    }),
  );
}

async function readThreadAggregates(
  tx: Prisma.TransactionClient,
  rootMessageIds: string[],
) {
  if (rootMessageIds.length === 0) {
    return new Map<string, { replyCount: number; lastReplyAt: Date | null }>();
  }
  const groups = await tx.chatMessage.groupBy({
    by: ['threadRootId'],
    where: { threadRootId: { in: rootMessageIds } },
    _count: { _all: true },
    _max: { createdAt: true },
  });
  return new Map(
    groups.flatMap((group) =>
      group.threadRootId
        ? [
            [
              group.threadRootId,
              {
                replyCount: group._count._all,
                lastReplyAt: group._max.createdAt,
              },
            ] as const,
          ]
        : [],
    ),
  );
}

function createSnapshotRepository(
  tx: Prisma.TransactionClient,
): ChatThreadSnapshotRepository {
  return {
    async resolveMessage(messageId) {
      return tx.chatMessage.findUnique({
        where: { id: messageId },
        select: {
          id: true,
          roomId: true,
          parentMessageId: true,
          threadRootId: true,
        },
      });
    },
    async canReadRoom(roomId, actor) {
      const access = await ensureChatRoomContentAccess({
        roomId,
        userId: actor.userId,
        roles: actor.roles,
        projectIds: actor.projectIds,
        groupIds: actor.groupIds,
        groupAccountIds: actor.groupAccountIds,
        accessLevel: 'read',
        client: tx as unknown as typeof prisma,
      });
      if (!access.ok) return false;
      return hasActiveChatProject({
        room: access.room,
        client: tx as unknown as typeof prisma,
      });
    },
    async readThread(input) {
      const rootRow = await tx.chatMessage.findFirst({
        where: {
          id: input.rootMessageId,
          roomId: input.roomId,
          parentMessageId: null,
          threadRootId: null,
        },
        select: messageSelect,
      });
      if (!rootRow) return null;

      const boundaryWhere: Prisma.ChatMessageWhereInput | undefined =
        input.boundary
          ? {
              OR: [
                { createdAt: { gt: input.boundary.createdAt } },
                {
                  createdAt: input.boundary.createdAt,
                  id: { gt: input.boundary.id },
                },
              ],
            }
          : undefined;
      const replyRows = await tx.chatMessage.findMany({
        where: {
          roomId: input.roomId,
          threadRootId: input.rootMessageId,
          parentMessageId: input.rootMessageId,
          ...boundaryWhere,
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: input.limit + 1,
        select: messageSelect,
      });
      const hasMore = replyRows.length > input.limit;
      const pageRows = replyRows.slice(0, input.limit);
      const [root, ...replies] = await hydrateMessages(tx, [
        rootRow,
        ...pageRows,
      ]);
      const aggregates = await readThreadAggregates(tx, [input.rootMessageId]);
      const aggregate = aggregates.get(input.rootMessageId) ?? {
        replyCount: 0,
        lastReplyAt: null,
      };
      return {
        root,
        replies,
        replyCount: aggregate.replyCount,
        lastReplyAt: aggregate.lastReplyAt,
        hasMore,
      };
    },
  };
}

async function resolveReplyTarget(
  tx: Prisma.TransactionClient,
  input: {
    rootMessageId: string;
    expectedRoomId?: string;
    actor: ChatThreadActor;
  },
): Promise<ChatReplyTarget | null> {
  const root = await tx.chatMessage.findFirst({
    where: {
      id: input.rootMessageId,
      parentMessageId: null,
      threadRootId: null,
      deletedAt: null,
      ...(input.expectedRoomId ? { roomId: input.expectedRoomId } : {}),
    },
    select: { id: true, roomId: true },
  });
  if (!root) return null;

  const access = await ensureChatRoomContentAccess({
    roomId: root.roomId,
    userId: input.actor.userId,
    roles: input.actor.roles,
    projectIds: input.actor.projectIds,
    groupIds: input.actor.groupIds,
    groupAccountIds: input.actor.groupAccountIds,
    accessLevel: 'post',
    client: tx as unknown as typeof prisma,
  });
  if (!access.ok) return null;
  if (
    !(await hasActiveChatProject({
      room: access.room,
      client: tx as unknown as typeof prisma,
    }))
  ) {
    return null;
  }
  return {
    rootMessageId: root.id,
    room: access.room,
    postWithoutView: access.postWithoutView === true,
  };
}

async function lockReplyTarget(
  tx: Prisma.TransactionClient,
  input: {
    rootMessageId: string;
    expectedRoomId?: string;
    actor: ChatThreadActor;
  },
): Promise<ChatReplyTarget | null> {
  const roots = await tx.$queryRaw<Array<{ id: string; roomId: string }>>(
    Prisma.sql`
      SELECT root."id", root."roomId"
      FROM "ChatMessage" AS root
      WHERE root."id" = ${input.rootMessageId}
        AND root."parentMessageId" IS NULL
        AND root."threadRootId" IS NULL
        AND root."deletedAt" IS NULL
      FOR UPDATE
    `,
  );
  const root = roots.length === 1 ? roots[0] : null;
  if (!root || (input.expectedRoomId && root.roomId !== input.expectedRoomId)) {
    return null;
  }

  const rooms = await tx.$queryRaw<
    Array<{
      id: string;
      type: string;
      projectId: string | null;
      isOfficial: boolean;
    }>
  >(Prisma.sql`
    SELECT room."id", room."type", room."projectId", room."isOfficial"
    FROM "ChatRoom" AS room
    WHERE room."id" = ${root.roomId}
      AND room."deletedAt" IS NULL
    FOR SHARE
  `);
  if (rooms.length !== 1) return null;
  const lockedProjectId = chatRoomProjectId(rooms[0]);
  if (lockedProjectId) {
    const projects = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT project."id"
      FROM "Project" AS project
      WHERE project."id" = ${lockedProjectId}
        AND project."deletedAt" IS NULL
      FOR SHARE
    `);
    if (projects.length !== 1) return null;
  }

  // Lock a current direct membership when one exists. Project/group claims
  // remain part of the canonical policy evaluation below; the room lock
  // protects those persisted grant fields from concurrent changes.
  await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT member."id"
    FROM "ChatRoomMember" AS member
    WHERE member."roomId" = ${root.roomId}
      AND member."userId" = ${input.actor.userId}
      AND member."deletedAt" IS NULL
    FOR SHARE
  `);

  const access = await ensureChatRoomContentAccess({
    roomId: root.roomId,
    userId: input.actor.userId,
    roles: input.actor.roles,
    projectIds: input.actor.projectIds,
    groupIds: input.actor.groupIds,
    groupAccountIds: input.actor.groupAccountIds,
    accessLevel: 'post',
    client: tx as unknown as typeof prisma,
  });
  if (!access.ok) return null;
  if (chatRoomProjectId(access.room) !== lockedProjectId) return null;
  return {
    rootMessageId: root.id,
    room: access.room,
    postWithoutView: access.postWithoutView === true,
  };
}

function isConcurrentRootStateConflict(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as {
    code?: unknown;
    message?: unknown;
    meta?: {
      code?: unknown;
      message?: unknown;
      database_error?: { code?: unknown; message?: unknown };
    };
  };
  const message = `${String(candidate.message ?? '')} ${JSON.stringify(
    candidate.meta ?? {},
  )}`;
  return (
    message.includes('ChatMessage_reply_parent_active_root') ||
    message.includes(
      'chat reply parent must be an active root in the same room',
    )
  );
}

export function createPrismaChatThreadRepository(
  client: typeof prisma,
): ChatThreadRepository {
  return {
    async listRootTimeline(input) {
      return client.$transaction(
        async (tx) => {
          const access = await ensureChatRoomContentAccess({
            roomId: input.roomId,
            userId: input.actor.userId,
            roles: input.actor.roles,
            projectIds: input.actor.projectIds,
            groupIds: input.actor.groupIds,
            groupAccountIds: input.actor.groupAccountIds,
            accessLevel: 'read',
            client: tx as unknown as typeof prisma,
          });
          if (!access.ok) return null;
          if (
            !(await hasActiveChatProject({
              room: access.room,
              client: tx as unknown as typeof prisma,
            }))
          ) {
            return null;
          }

          const where: Prisma.ChatMessageWhereInput = {
            roomId: input.roomId,
            parentMessageId: null,
            threadRootId: null,
            deletedAt: null,
          };
          if (input.before) where.createdAt = { lt: input.before };
          if (input.tag) where.tags = { array_contains: [input.tag] };
          if (input.query) {
            where.OR = [
              { body: { contains: input.query, mode: 'insensitive' } },
              {
                threadReplies: {
                  some: {
                    deletedAt: null,
                    body: { contains: input.query, mode: 'insensitive' },
                  },
                },
              },
            ];
          }
          const rows = await tx.chatMessage.findMany({
            where,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: input.limit,
            select: messageSelect,
          });
          const messages = await hydrateMessages(tx, rows);
          const aggregates = await readThreadAggregates(
            tx,
            rows.map((row) => row.id),
          );
          return messages.map((message, index): ChatRootTimelineMessage => {
            const aggregate = aggregates.get(message.id) ?? {
              replyCount: 0,
              lastReplyAt: null,
            };
            return {
              ...message,
              body: rows[index].body,
              replyCount: aggregate.replyCount,
              lastReplyAt: aggregate.lastReplyAt,
            };
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
      );
    },
    async listKnowledgeShareSummaries(input) {
      return client.$transaction(
        async (tx) => {
          const access = await ensureChatRoomContentAccess({
            roomId: input.roomId,
            userId: input.actor.userId,
            roles: input.actor.roles,
            projectIds: input.actor.projectIds,
            groupIds: input.actor.groupIds,
            groupAccountIds: input.actor.groupAccountIds,
            accessLevel: 'read',
            client: tx as unknown as typeof prisma,
          });
          if (!access.ok) return null;
          if (access.room.allowExternalUsers) return null;
          if (
            !(await hasActiveChatProject({
              room: access.room,
              client: tx as unknown as typeof prisma,
            }))
          ) {
            return null;
          }

          const rows = await tx.knowledgeShare.findMany({
            where: {
              destinationRoomId: input.roomId,
              chatMessageId: { in: input.messageIds },
              status: { in: ['posted', 'revoked'] },
              chatMessage: {
                is: {
                  roomId: input.roomId,
                  parentMessageId: null,
                  threadRootId: null,
                  deletedAt: null,
                },
              },
            },
            select: knowledgeShareSummarySelect,
          });
          const byMessageId = new Map<
            string,
            ChatKnowledgeShareMessageSummary
          >();
          for (const row of rows) {
            const summary = mapKnowledgeShareSummary(row);
            if (!summary || !row.chatMessageId) continue;
            byMessageId.set(row.chatMessageId, {
              messageId: row.chatMessageId,
              ...summary,
            });
          }
          return input.messageIds.flatMap((messageId) => {
            const summary = byMessageId.get(messageId);
            return summary ? [summary] : [];
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
      );
    },
    async listReadBoundaryEligibility(input) {
      if (
        input.messageIds.length === 0 ||
        input.messageIds.length > 100 ||
        new Set(input.messageIds).size !== input.messageIds.length
      ) {
        return null;
      }
      return client.$transaction(
        async (tx) => {
          const access = await ensureChatRoomContentAccess({
            roomId: input.roomId,
            userId: input.actor.userId,
            roles: input.actor.roles,
            projectIds: input.actor.projectIds,
            groupIds: input.actor.groupIds,
            groupAccountIds: input.actor.groupAccountIds,
            accessLevel: 'read',
            client: tx as unknown as typeof prisma,
          });
          if (!access.ok) return null;
          if (
            !(await hasActiveChatProject({
              room: access.room,
              client: tx as unknown as typeof prisma,
            }))
          ) {
            return null;
          }

          const rows = await tx.chatMessage.findMany({
            where: {
              roomId: access.room.id,
              id: { in: input.messageIds },
              messageType: 'text',
            },
            select: {
              id: true,
              historicalImport: true,
              deletedAt: true,
            },
          });
          const byId = new Map(
            rows.map((row) => [
              row.id,
              row.historicalImport === false && row.deletedAt === null,
            ]),
          );
          if (
            byId.size !== input.messageIds.length ||
            input.messageIds.some((id) => !byId.has(id))
          ) {
            return null;
          }
          return input.messageIds.map((messageId) => ({
            messageId,
            readBoundaryEligible: byId.get(messageId) === true,
          }));
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
      );
    },
    async withReadSnapshot(operation) {
      return client.$transaction(
        async (tx) => operation(createSnapshotRepository(tx)),
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
      );
    },
    async prepareReply(input) {
      return client.$transaction((tx) => resolveReplyTarget(tx, input), {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      });
    },
    async createReply(input) {
      try {
        return await client.$transaction(
          async (tx) => {
            const target = await lockReplyTarget(tx, input);
            if (!target) return null;
            const row = await tx.chatMessage.create({
              data: {
                roomId: target.room.id,
                userId: input.actor.userId,
                messageType: 'text',
                parentMessageId: target.rootMessageId,
                threadRootId: target.rootMessageId,
                body: input.draft.body,
                tags: input.draft.tags,
                mentions: input.draft.mentions as Prisma.InputJsonValue,
                mentionsAll: input.draft.mentionsAll,
                createdBy: input.actor.userId,
                updatedBy: input.actor.userId,
                ...(input.draft.ackRequest
                  ? {
                      ackRequest: {
                        create: {
                          roomId: target.room.id,
                          requiredUserIds:
                            input.draft.ackRequest.requiredUserIds,
                          requestedUserIds:
                            input.draft.ackRequest.requestedUserIds,
                          requestedGroupIds:
                            input.draft.ackRequest.requestedGroupIds,
                          requestedRoles: input.draft.ackRequest.requestedRoles,
                          dueAt: input.draft.ackRequest.dueAt,
                          createdBy: input.actor.userId,
                        },
                      },
                    }
                  : {}),
              },
              select: messageSelect,
            });
            const [message] = await hydrateMessages(tx, [row]);
            if (!message) {
              throw new Error('Created chat reply was not readable');
            }
            return { target, message };
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
        );
      } catch (error) {
        if (isConcurrentRootStateConflict(error)) return null;
        throw error;
      }
    },
  };
}

export const prismaChatThreadRepository =
  createPrismaChatThreadRepository(prisma);
