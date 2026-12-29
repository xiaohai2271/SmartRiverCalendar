# Stage 1: Build
FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10 --activate
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

# Stage 2: Serve with Nginx
FROM nginx:1.27-alpine
RUN apk add --no-cache openssl
COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY entrypoint.sh /entrypoint.sh
RUN sed -i 's/\r$//' /entrypoint.sh && chmod +x /entrypoint.sh

# ⚠️ 自签名证书仅供开箱即用测试，生产环境必须替换为正规 CA 签发的证书
# 替换方法：将证书文件挂载到 /etc/nginx/ssl/ 目录（见 docker-compose.yml SSL_CERT_PATH 配置）
RUN mkdir -p /etc/nginx/ssl && \
    openssl req -x509 -nodes -days 3650 \
      -newkey rsa:2048 \
      -keyout /etc/nginx/ssl/key.pem \
      -out /etc/nginx/ssl/cert.pem \
       -subj "/O=RiverCalendar/CN=localhost" 2>/dev/null

EXPOSE 80 443
ENTRYPOINT ["/entrypoint.sh"]
