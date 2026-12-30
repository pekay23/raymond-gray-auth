# Railway Keycloak Deployment
FROM quay.io/keycloak/keycloak:26.8.4-2 AS builder

# Enable health and metrics
ENV KC_HEALTH_ENABLED=true
ENV KC_METRICS_ENABLED=true
ENV KC_DB=postgres

# Build optimized image
RUN /opt/keycloak/bin/kc.sh build

# Runtime stage
FROM quay.io/keycloak/keycloak:26.8.4-2

COPY --from=builder /opt/keycloak/ /opt/keycloak/

# Copy theme and realm import
COPY themes/ /opt/keycloak/themes/
COPY realm-import/ /opt/keycloak/data/import/

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=90s --retries=3 \
  CMD ["bash", "-c", "timeout 1 bash -c '</dev/tcp/127.0.0.1/9000'"]

# Run as the Keycloak image user.
USER 1000

# Default command - use optimized build from builder stage
CMD ["start", "--optimized", "--http-enabled=true", "--import-realm"]
