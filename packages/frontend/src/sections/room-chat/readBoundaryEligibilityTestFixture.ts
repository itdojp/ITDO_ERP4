// The pre-existing UI fixtures depict ordinary native posts. Their mocked API
// explicitly reports these requests as eligible, without changing /read assertions.
export function nativeReadBoundaryFixture(path: string, init?: RequestInit) {
  if (!/^\/chat-rooms\/[^/]+\/read-boundary-eligibility$/.test(path))
    return undefined;
  if (init?.method !== 'POST' || typeof init.body !== 'string')
    throw new Error('Invalid eligibility fixture request');
  const body = JSON.parse(init.body) as { messageIds: string[] };
  if (
    !Array.isArray(body.messageIds) ||
    body.messageIds.length < 1 ||
    body.messageIds.length > 100 ||
    new Set(body.messageIds).size !== body.messageIds.length
  )
    throw new Error('Invalid eligibility fixture IDs');
  return {
    items: body.messageIds.map((messageId) => ({
      messageId,
      readBoundaryEligible: true,
    })),
  };
}
