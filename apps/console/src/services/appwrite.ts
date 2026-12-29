import { Client, Account } from 'appwrite'

export const APPWRITE_ENDPOINT = (import.meta.env.VITE_APPWRITE_ENDPOINT as string | undefined) || 'https://app.menghuan.life/v1'
export const APPWRITE_PROJECT_ID = (import.meta.env.VITE_APPWRITE_PROJECT_ID as string | undefined) || '6b32593800118b039205'

// Appwrite 浏览器原生客户端
export const appwriteClient = new Client()
  .setEndpoint(APPWRITE_ENDPOINT)
  .setProject(APPWRITE_PROJECT_ID)

export const account = new Account(appwriteClient)
