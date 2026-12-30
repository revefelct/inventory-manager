FROM node:22-slim
ENV NODE_ENV=production TZ=America/Los_Angeles DB_PATH=/data/kickz.db PORT=3000
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY server.js reset-password.js billing.js payments.js sizes.js ./
COPY public ./public
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://localhost:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["npm", "start"]
