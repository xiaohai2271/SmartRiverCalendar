#!/bin/sh
set -e

# 如果挂载了自定义证书（非空文件），覆盖默认自签名证书
if [ -s /etc/nginx/ssl/custom-cert.pem ] && [ -s /etc/nginx/ssl/custom-key.pem ]; then
  cp /etc/nginx/ssl/custom-cert.pem /etc/nginx/ssl/cert.pem
  cp /etc/nginx/ssl/custom-key.pem /etc/nginx/ssl/key.pem
fi

exec nginx -g 'daemon off;'
