<script setup lang="ts">
import SiteHeader from '../components/SiteHeader.vue'
import SiteFooter from '../components/SiteFooter.vue'
import HomeView from '../views/HomeView.vue'
</script>

<template>
  <div class="public-layout">
    <SiteHeader />
    <main>
      <HomeView />
    </main>
    <SiteFooter />
  </div>
</template>

<style scoped>
.public-layout { min-height: 100vh; display: flex; flex-direction: column; }
main { flex: 1; }
</style>
