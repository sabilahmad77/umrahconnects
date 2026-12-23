import { describe, expect, it } from 'vitest';
import { auditDetails, auditStates } from './audit-details';

describe('audit details of traveler records', () => {
  it('keeps status and dates, and names changed fields without their content', () => {
    const before = { id: '1', status: 'OPEN', requesterEmail: 'a@people.test', description: 'old', updatedAt: 1 };
    const after = { ...before, status: 'RESOLVED', description: 'private words', updatedAt: 2 };
    const states = auditStates('visa_service_request', before, after);
    expect(states).toEqual({
      beforeState: { id: '1', status: 'OPEN' },
      afterState: { id: '1', status: 'RESOLVED', changed: ['description'] },
    });
  });

  it('shows an old document list as a number and leaves out names and reasons', () => {
    expect(auditDetails('visa_document', [{ name: 'Passport of X' }])).toEqual({ documents: 1 });
    expect(auditDetails('visa_document', { applicationId: 'a', name: 'n', reason: 'r' })).toEqual({ applicationId: 'a' });
  });

  it('leaves other resources and empty states alone', () => {
    expect(auditDetails('tenant', { name: 'Org' })).toEqual({ name: 'Org' });
    expect(auditStates('visa_document', undefined, undefined)).toEqual({ beforeState: undefined, afterState: undefined });
  });
});
