# Cloud Run 이미지 — Node 24 가 타입을 지우고 src/index.ts 를 바로 돌린다(빌드 단계 · 의존성 없음).
FROM node:24-slim
WORKDIR /app
COPY package.json ./
COPY src ./src
ENV NODE_ENV=production
USER node
CMD ["node", "src/index.ts"]
