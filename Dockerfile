# The gateway image. Model weights are not baked in: mount them read-only at /models (agent-obf models pull fills a
# volume), or run rules only. The process runs as the unprivileged node user on a read-only root filesystem.
FROM node:24.22.1-alpine@sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53
WORKDIR /app
COPY package.json package-lock.json LICENSE THIRD_PARTY_LICENSES.txt ./
# MODELS=1 adds the runtime for local model detectors (onnxruntime, transformers.js; about 0.7 GB more)
ARG MODELS=0
RUN npm ci --omit=dev $( [ "$MODELS" = 1 ] || echo --omit=optional ) --ignore-scripts && npm cache clean --force
COPY bin ./bin
COPY src ./src
COPY data ./data
ENV NODE_ENV=production AGENT_OBF_MODELS=/models
USER node
EXPOSE 8787
ENTRYPOINT ["node", "bin/agent-obf-gateway.js"]
CMD ["/config/gateway.json"]
