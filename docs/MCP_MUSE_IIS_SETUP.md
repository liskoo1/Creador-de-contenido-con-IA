# Guía de despliegue: Servidor MCP para Meta Muse en IIS (`mcp.helpmeagro.online`)

Esta configuración conecta **Meta Muse** por **MCP (Streamable HTTP)** a tu instancia de *Creador de contenido con IA* en `5.134.118.222` **sin tocar HelpMeAgro**, manteniendo el panel web 100% privado en local y permitiendo retirar **ngrok**.

---

## 1. DNS en DonDominio (1 minuto)
En la zona DNS de `helpmeagro.online`:
- Crear un registro **A**:
  - **Host / Nombre**: `mcp` (quedará `mcp.helpmeagro.online`)
  - **Valor / IP**: `5.134.118.222`
  - **TTL**: 300 o valor por defecto

---

## 2. Configurar credenciales MCP en `backend/.env` (en producción)
Añade estas variables al final de `C:\Users\Administrator\Desktop\Creador de contenido con IA\backend\.env` (genera secretos largos aleatorios):

```env
MCP_PUBLIC_URL=https://mcp.helpmeagro.online
MCP_ADMIN_USER=admin
MCP_ADMIN_PASSWORD=<tu-contraseña-larga-segura>
MCP_BEARER_TOKEN=<token-aleatorio-64-caracteres-hex>
```

> Para generar un token seguro en PowerShell:
> `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

---

## 3. Sitio dedicado en IIS (sin tocar `helpmeagro.online`)
1. **Instalar ARR (Application Request Routing 3.0)** si aún no está instalado (ya tienes URL Rewrite):
   - En IIS Manager → selecciona el nodo del servidor → **Application Request Routing Cache** → **Server Proxy Settings** → marcar **Enable proxy** y **desmarcar** *Reverse rewrite host in response headers* (`reverseRewriteHostInResponseHeaders="false"`, imprescindible para que el redirect OAuth `302` hacia Meta Muse no se reescriba) → Aplicar.
   - *(En URL Rewrite → View Server Variables)*: añadir `HTTP_X_FORWARDED_PROTO` y `HTTP_X_FORWARDED_HOST` a la lista permitida.
2. **Crear carpeta vacía** para el sitio nuevo: `C:\inetpub\mcp-helpmeagro`.
3. **Copiar** `config/iis/mcp.helpmeagro.online/web.config` dentro de `C:\inetpub\mcp-helpmeagro\web.config`.
4. **Crear Sitio Web nuevo en IIS**:
   - Nombre: `mcp.helpmeagro.online`
   - Ruta física: `C:\inetpub\mcp-helpmeagro`
   - Binding HTTP: Puerto `80`, Host name `mcp.helpmeagro.online`
   - *(Dejar el sitio de `helpmeagro.online` completamente intacto)*.
5. **Certificado SSL gratis con Certify The Web**:
   - Abrir **Certify The Web** → **New Certificate** → seleccionar el sitio `mcp.helpmeagro.online` → **Request Certificate**.
   - Automáticamente creará el binding HTTPS (`443` con SNI) y renovará el certificado.

---

## 4. Verificación rápida de seguridad
Desde cualquier navegador o terminal externa:
- `https://mcp.helpmeagro.online/` → debe devolver **404** (panel web invisible desde fuera).
- `https://mcp.helpmeagro.online/api/posts` → debe devolver **404** (API privada invisible desde fuera).
- `https://mcp.helpmeagro.online/mcp` sin token → debe devolver **401 Unauthorized** con cabecera `WWW-Authenticate`.
- `https://mcp.helpmeagro.online/.well-known/oauth-protected-resource` → debe devolver **200 JSON**.

---

## 5. Conectar en Meta Muse
En **Meta Muse** (*Settings → Connectors → Add Custom Connector*, o por chat):
- **Name**: `HelpMeAgro Creador IA`
- **Transport**: `Streamable HTTP`
- **URL**: `https://mcp.helpmeagro.online/mcp`
- **Auth**: `OAuth` (se abrirá tu pantalla privada de login con `MCP_ADMIN_USER` y `MCP_ADMIN_PASSWORD`) — o **Bearer Token** usando `MCP_BEARER_TOKEN`.

---

## 6. (Opcional) Retirar ngrok definitivamente
Una vez verificado que `https://mcp.helpmeagro.online/output/<cualquier-archivo.png>` carga correctamente por HTTPS:
1. En `backend/.env` cambia `SERVER_URL=https://mcp.helpmeagro.online`.
2. En `iniciar.bat` elimina o comenta la línea que lanza `ngrok` (ya no lo necesitarás para Instagram/Facebook ni caducarán las URLs de las imágenes).
