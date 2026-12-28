# Firebase Cloud Functions (histórico)

Este directorio conserva la implementación anterior como referencia. La API activa corre en Vercel (`api/`) y las tareas programadas en GitHub Actions.

Para configurar, desplegar o ejecutar el sistema actual, seguí el [runbook de despliegue](../README.md#despliegue-a-producción). Este directorio no se despliega ni se usa para rollback.

## Retiro del trigger de correos de seguridad

El inventario de producción confirmó que `onNotificacionEmail` sigue activo en `streamcontrol-10837`, región `us-central1`, como función de 1.ª generación que escucha altas en `notificacionesEmail/{docId}`. Cambiar su código en este directorio o publicar Hosting, reglas o Vercel no reemplaza la función activa.

1. Publicá y verificá primero la API Express actualizada: `POST /api/onNotificacionEmail` procesa la misma cola para clientes nuevos y anteriores, con destinatario resuelto en Firebase Auth.
2. Con autorización de producción, retirá únicamente el trigger antiguo. Revisá que el CLI muestre solo `onNotificacionEmail(us-central1)` antes de confirmar:

   ```sh
   firebase functions:delete onNotificacionEmail --region us-central1 --project streamcontrol-10837
   ```

3. Confirmá que el inventario ya no incluya esa función con `firebase functions:list --project streamcontrol-10837`. Después publicá las reglas y el cliente. Verificá con cuentas de prueba que un cambio de contraseña y uno de correo generen un solo mensaje cada uno, dirigido al correo actual de Firebase Auth.

El retiro es parte obligatoria del cierre: mientras convivan ambos manejadores puede haber envíos duplicados y el trigger anterior todavía procesa datos del cliente. Los eventos ya iniciados pueden terminar durante el retiro. No se requiere desplegar ninguna Cloud Function.
