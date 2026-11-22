import { IdentityConflictError, PermanentProviderError } from './keycloak-admin.mjs';

export class InvitationWorker {
  constructor({ repository, identityProvider, logger = console }) {
    this.repository = repository;
    this.identityProvider = identityProvider;
    this.logger = logger;
  }

  async runOnce() {
    const item = await this.repository.claimNext();
    if (!item) return false;
    try {
      let operation = await this.repository.get(item.operationId);
      if (new Date(operation.expiresAt).getTime() <= Date.now()) {
        await this.repository.expireOutbox(item);
        return true;
      }
      if (item.eventType === 'create_and_invite' && !operation.keycloakUserId) {
        const identity = await this.identityProvider.ensureIdentity(operation);
        if (identity.kind !== 'ready') {
          await this.repository.markManualReview(item);
          return true;
        }
        await this.repository.markIdentity(item.operationId, identity.userId);
        operation = await this.repository.get(item.operationId);
      }
      const delivery = await this.repository.beginDispatch(item);
      if (!delivery) return true;
      try {
        await this.identityProvider.sendEnrollmentEmail(delivery.operation.keycloakUserId, delivery.operation.expiresAt);
        await this.repository.markSent(item);
      } catch {
        await this.repository.markUncertain(item);
        this.logger.error({ operationId: item.operationId }, 'Invitation delivery outcome is uncertain');
      }
    } catch (error) {
      if (error instanceof IdentityConflictError) {
        await this.repository.markManualReview(item);
      } else if (error instanceof PermanentProviderError) {
        await this.repository.markFailed(item, error.code);
        this.logger.error({ operationId: item.operationId, code: error.code }, 'Permanent auth provider rejection');
      } else {
        await this.repository.retryPreparation(item);
        this.logger.error({ operationId: item.operationId }, 'Invitation preparation failed and will be retried');
      }
    }
    return true;
  }

  async reconcileEnrollment() {
    const operation = await this.repository.nextEnrollmentCandidate();
    if (!operation) return false;
    try {
      if (await this.identityProvider.isEnrolled(operation.keycloakUserId)) {
        await this.repository.markEnrolled(operation.operationId);
      } else if (new Date(operation.expiresAt).getTime() <= Date.now()) {
        await this.repository.expireOperation(operation.operationId);
      }
    } catch {
      this.logger.error({ operationId: operation.operationId }, 'Enrollment status check failed');
    }
    return true;
  }

  async reconcileProvisioningMembershipCleanup() {
    const operation = await this.repository.nextProvisioningMembershipCleanup();
    if (!operation) return false;
    try {
      await this.identityProvider.removeFromProvisioningGroup(operation.keycloakUserId);
      await this.repository.markProvisioningGroupRemoved(operation.operationId);
    } catch {
      this.logger.error({ operationId: operation.operationId }, 'Provisioning group cleanup failed');
    }
    return true;
  }
}
