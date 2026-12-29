<script setup lang="ts">
const features = [
  { icon: "📅", title: "多视图模式", description: "日/周/月/年四种视图模式，自由切换，满足不同时间维度的管理需求。" },
  { icon: "📊", title: "多日历管理", description: "支持多个日历账户，独立颜色标识，一目了然。" },
  { icon: "🔗", title: "外部日历支持", description: "支持 Exchange EWS 和 CalDAV 协议，可同步飞书、钉钉等外部日历。" },
  { icon: "🏮", title: "农历与节假日", description: "完整农历日期显示，传统节日与节气，法定节假日、调休补班自动标注。" },
  { icon: "✅", title: "待办事项", description: "集成待办管理功能，与日历事件无缝结合，高效规划每一天。" },
  { icon: "🔔", title: "智能提醒系统", description: "独立提醒弹窗窗口，支持稍后提醒、标记完成，与精简面板智能协调。" },
  { icon: "📋", title: "日程管理", description: "时间交集匹配检索，固定分组展示，右键菜单快捷操作。" },
  { icon: "🖥️", title: "精简面板", description: "紧凑/默认/宽松三种尺寸，实时时钟与农历显示，快速查看日程。" },
  { icon: "🌙", title: "深色主题", description: "浅色/深色模式自由切换，Fluent Design 设计规范，呵护双眼。" }
]
</script>

<template>
  <section class="features" id="features">
    <div class="container">
      <h2 class="section-title">核心功能</h2>
      <p class="section-desc">小河日历为你提供全方位的智能时间管理体验</p>
      <div class="features-grid">
        <div v-for="(feature, index) in features" :key="index" class="feature-card fluent-card">
          <div class="feature-icon">{{ feature.icon }}</div>
          <h3 class="feature-title">{{ feature.title }}</h3>
          <p class="feature-desc">{{ feature.description }}</p>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.features { padding: var(--space-3xl) var(--space-xl); background: var(--bg-section); }
.section-title { text-align: center; font-size: var(--font-size-2xl); font-weight: 700; color: var(--text-primary); margin-bottom: var(--space-sm); }
.section-desc { text-align: center; font-size: var(--font-size-md); color: var(--text-secondary); margin-bottom: var(--space-2xl); }
.features-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: var(--space-lg); }
.feature-card { padding: var(--space-xl) var(--space-lg); text-align: center; }
.feature-icon { font-size: 40px; margin-bottom: var(--space-md); }
.feature-title { font-size: var(--font-size-lg); font-weight: 600; color: var(--text-primary); margin-bottom: var(--space-sm); }
.feature-desc { font-size: var(--font-size-base); color: var(--text-secondary); line-height: 1.6; }
@media (max-width: 768px) { .features-grid { grid-template-columns: repeat(2, 1fr); } .section-title { font-size: var(--font-size-xl); } }
@media (max-width: 480px) { .features-grid { grid-template-columns: 1fr; } .features { padding: var(--space-2xl) var(--space-md); } .feature-card { padding: var(--space-lg); } }
</style>
