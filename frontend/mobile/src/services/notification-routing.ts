export const notificationRoute = (data: unknown) => {
  if (!data || typeof data !== 'object') return null;
  const eventId = (data as { securityEventId?: unknown }).securityEventId;
  return typeof eventId === 'string' && /^[a-f\d]{24}$/i.test(eventId)
    ? (`/alerts/${eventId}` as const)
    : null;
};
