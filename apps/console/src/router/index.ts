import { createRouter, createWebHistory } from 'vue-router'
import type { RouteRecordRaw, RouteLocationNormalized } from 'vue-router'
import { useAuthStore } from '../stores/auth'

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    component: () => import('../layouts/PublicLayout.vue'),
    children: [
      {
        path: '',
        name: 'home',
        redirect: () => {
          const authStore = useAuthStore()
          return authStore.isAuthenticated ? { name: 'profile' } : { name: 'login' }
        },
      },
      {
        path: 'login',
        name: 'login',
        component: () => import('../views/LoginView.vue'),
        meta: { requiresAuth: false },
      },
      {
        path: 'register',
        name: 'register',
        component: () => import('../views/RegisterView.vue'),
        meta: { requiresAuth: false },
      },
      {
        path: 'forgot-password',
        name: 'forgot-password',
        component: () => import('../views/ForgotPasswordView.vue'),
        meta: { requiresAuth: false },
      },
      {
        path: '/auth/callback',
        name: 'OAuthCallback',
        component: () => import('../views/OAuthCallbackView.vue'),
        meta: { requiresAuth: false },
      },
    ],
  },
  {
    path: '/console',
    component: () => import('../layouts/ConsoleLayout.vue'),
    meta: { requiresAuth: true },
    children: [
      {
        path: '',
        redirect: '/console/profile',
      },
      {
        path: 'profile',
        name: 'profile',
        component: () => import('../views/ProfileView.vue'),
      },
      {
        path: 'security',
        name: 'security',
        component: () => import('../views/SecurityView.vue'),
      },
      {
        path: 'third-party',
        name: 'third-party',
        component: () => import('../views/ThirdPartyCalendarView.vue'),
        meta: { requiresAuth: true },
      },
      {
        path: 'trash',
        name: 'trash',
        component: () => import('../views/TrashView.vue'),
      },
    ],
  },
]

const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior: () => ({ top: 0 }),
})

/**
 * 校验站内跳转路径，防止开放重定向。
 */
export function isSafeInternalRedirect(target: unknown): target is string {
  return typeof target === 'string' && target.startsWith('/') && !target.startsWith('//')
}

router.beforeEach(async (to: RouteLocationNormalized, _from, next) => {
  const authStore = useAuthStore()

  if (!authStore.initialized || (authStore.isAuthenticated && !authStore.user)) {
    await authStore.initialize()
  }

  const requiresAuth = to.matched.some(record => record.meta.requiresAuth)

  if (requiresAuth && !authStore.isAuthenticated) {
    next({ name: 'login', query: { redirect: to.fullPath } })
  } else if (authStore.isAuthenticated && (to.name === 'login' || to.name === 'register')) {
    const redirect = isSafeInternalRedirect(to.query.redirect) ? to.query.redirect : '/console/profile'
    next(redirect)
  } else {
    next()
  }
})

export default router
