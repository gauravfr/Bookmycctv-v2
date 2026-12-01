import { Types } from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CameraAssignmentModel } from '../src/modules/assignments/camera-assignment.model.js';
import { upsertCameraAssignment } from '../src/modules/users/admin.routes.js';

describe('camera assignment mutation', () => {
  afterEach(() => vi.restoreAllMocks());

  it('upserts the organization-scoped client-camera pair to prevent duplicates', async () => {
    const organizationId = new Types.ObjectId();
    const clientId = new Types.ObjectId();
    const cameraId = new Types.ObjectId();
    const assignedBy = new Types.ObjectId();
    const assignment = { organizationId, clientId, cameraId };
    const update = vi.spyOn(CameraAssignmentModel, 'findOneAndUpdate').mockResolvedValue(
      assignment as never,
    );

    await expect(
      upsertCameraAssignment({
        organizationId,
        clientId,
        cameraId,
        assignedBy,
        permissions: ['camera:view'],
      }),
    ).resolves.toBe(assignment);

    expect(update).toHaveBeenCalledWith(
      { organizationId, clientId, cameraId },
      expect.objectContaining({
        $set: { permissions: ['camera:view'], assignedBy },
        $setOnInsert: { assignedAt: expect.any(Date) },
      }),
      { new: true, upsert: true, runValidators: true },
    );
  });
});
