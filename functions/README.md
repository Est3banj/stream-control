# Firebase Cloud Functions (histórico)

Este directorio conserva la implementación anterior como referencia. La API activa corre en Vercel (`api/`) y las tareas programadas en GitHub Actions.

Para configurar, desplegar o ejecutar el sistema actual, seguí el [runbook de despliegue](../README.md#despliegue-a-producción). Este directorio no se despliega ni se usa para rollback.

## Retiro del trigger de correos de seguridad

El inventario de producción confirmó que `onNotificacionEmail` sigue activo en `streamcontrol-10837`, región `us-central1`, como función de 1.ª generación que escucha altas en `notificacionesEmail/{docId}`. Cambiar su código en este directorio o publicar Hosting, reglas o Vercel no reemplaza la función activa.

El retiro del trigger está bloqueado por facturación. La migración no depende de ese retiro: Vercel procesa `notificacionesEmailV2` mediante `POST /api/onNotificacionEmailV2`. La ruta `POST /api/onNotificacionEmail` sigue atendiendo exclusivamente `notificacionesEmail` durante la transición. Ambas requieren bearer y toman el destinatario de Firebase Auth. No copiar ni reenviar documentos entre colas.

### Publicación por etapas (requiere autorización de producción)

1. **Preparar dependencias.** Publicá primero Express y las reglas de transición. Verificá que ambas rutas existan y que las reglas permitan altas V2 con el esquema mínimo y sigan aceptando el payload anterior. El cliente anterior sigue operativo.
2. **Publicar el cliente V2.** Con cuentas de prueba, comprobá ambos cambios de credenciales en un navegador limpio y después de actualizar una PWA instalada: un documento V2 por cambio, ninguna alta legacy, un envío al correo actual de Auth y ningún reenvío al repetir la llamada. Conservá una pestaña con la versión anterior para comprobar la compatibilidad. Las pestañas viejas todavía pueden activar el trigger, que puede procesar datos del cliente y duplicar un envío con Express. La deduplicación de Express solo cubre sus propios intentos por documento.
3. **Esperar la migración de clientes.** Definí un período de observación y registrá la última alta legacy, la última llamada a su ruta y el volumen V2. Observá las altas además de las llamadas: puede haber clientes que solo escriban. La actualización automática del service worker no prueba que todas las pestañas abiertas o instalaciones offline hayan migrado. Si no hay visibilidad suficiente, extendé la transición; antes del corte, avisá que las sesiones antiguas deben recargar o reabrir la app. Los clientes rezagados pueden cambiar sus credenciales pero perder el aviso.
4. **Cerrar altas legacy.** En una publicación separada de reglas, reemplazá solo el `allow create` de `match /notificacionesEmail/{docId}` por `allow create: if false;`. Corré el test de reglas en modo de cierre. Mantené la ruta anterior durante el drenaje de llamadas en vuelo a documentos existentes; las reglas de cliente no limitan el Admin SDK ni cancelan eventos ya disparados. Comprobá que no haya escritores privilegiados que sigan creando docs legacy. Retirá la ruta anterior una vez drenada la cola. Cuando la facturación lo permita, el trigger se puede retirar por separado.

**Rollback:** antes del cierre se puede volver al cliente anterior, reactivando el riesgo legacy. Mantené ruta y reglas V2 mientras pueda haber clientes V2 cacheados. Después del cierre, para volver a un cliente legacy primero tendrías que reabrir deliberadamente sus altas (y restaurar la ruta si fue retirada); preferí corregir V2.

### Prueba local de reglas

```sh
firebase emulators:exec --only firestore --project demo-security-notifications \
  'node --test smoke/security-notification.rules.mjs'
```

Para validar el cierre, aplicá el cambio de `allow create` en una copia local y ejecutá el mismo comando desde esa copia con `EXPECT_LEGACY_CREATE=0`.
