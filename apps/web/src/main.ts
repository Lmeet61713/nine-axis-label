/**
 * 模块：Web 应用入口（T02）
 * 职责：创建 Vue 应用，挂载 Pinia、Vue Router、Element Plus（中文 locale）与全局样式。
 * 边界：不包含页面业务逻辑或路由定义。
 * 关联：ADR-0006；tasks T02。
 */
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import ElementPlus from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import 'element-plus/dist/index.css'
import App from './App.vue'
import router from './router'
import './styles/main.css'

const app = createApp(App)

app.use(createPinia())
app.use(router)
app.use(ElementPlus, { locale: zhCn })
app.mount('#app')
