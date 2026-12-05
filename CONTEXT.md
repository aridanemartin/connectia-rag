# Connectia RAG

Servicio que responde preguntas en español con citas, usando solo la documentación institucional que el centro publica.

## Language

### Documentación

**Documento**:
Unidad lógica de información institucional (p. ej. «Matrícula Ciclos Formativos») que existe a lo largo del tiempo con distintas versiones.
_Avoid_: archivo, fichero

**Versión**:
Contenido concreto de un Documento en un momento dado; es lo que se trocea y se indexa.
_Avoid_: revisión, copia

**Versión activa**:
La única Versión de un Documento que se usa para responder preguntas.
_Avoid_: versión publicada, versión actual

**Versión candidata**:
Versión ya indexada que aún no es la Versión activa, a la espera de activarse automáticamente o de una revisión humana.
_Avoid_: borrador, versión pendiente

**Requiere revisión**:
Propiedad de una Fuente por la que ninguna Versión candidata suya se activa sin aprobación humana.
_Avoid_: modo manual, aprobación obligatoria

**Curso académico**:
Año escolar al que se refiere una Versión, escrito siempre como `AAAA-AAAA` con años consecutivos (p. ej. `2026-2027`); lo fija el personal del centro en la Fuente, no se deduce del texto.
_Avoid_: año, curso (a secas), `26-27`, `26/27`

### Fuentes

**Fuente**:
URL pública, dada de alta, modificada o eliminada a través de la API de administración, de la que el RAG obtiene por sí mismo el contenido de un Documento (página de Google Sites o Google Doc).
_Avoid_: origen, enlace, URL

**Audiencia**:
Perfil mínimo que puede recibir respuestas basadas en una Fuente: `guest` o `teacher`, en orden creciente (el `teacher` ve lo del `guest`). Quien pregunta declara su Audiencia; si no la declara, es `guest`. Nunca puede superar la Audiencia máxima de su Token de consumidor.
_Avoid_: rol, permiso, visibilidad, «todos los usuarios», «alumnado», «profesorado»

**API de administración**:
Conjunto de operaciones con las que el personal del centro gestiona las Fuentes, lanza Comprobaciones, revisa fragmentos y aprueba Versiones candidatas; no la usan los consumidores que solo preguntan.
_Avoid_: panel, backoffice, admin

**URL de origen**:
URL pública de la que procede el contenido de una Versión; toda respuesta encontrada la muestra para cada cita.
_Avoid_: fuente (cuando se habla de la URL), referencia

**Enlace relacionado**:
Enlace que aparece dentro del texto de un fragmento y apunta a otro recurso (formulario, Doc, PDF), sea o no una Fuente registrada.
_Avoid_: link, referencia, URL relacionada

**Comprobación**:
Consulta periódica (cada hora) o manual («Actualizar ahora») de una Fuente para detectar si su contenido ha cambiado; solo un cambio en el texto extraído genera una nueva Versión.
_Avoid_: sincronización, crawl, refresco

### Acceso

**Consumidor**:
Sistema externo autorizado a hacer preguntas al RAG en nombre de sus usuarios (p. ej. el backend de Connectia); es quien autentica a las personas, no el RAG.
_Avoid_: cliente, usuario, frontend

**Token de consumidor**:
Secreto con el que un Consumidor se identifica al preguntar; cada uno lleva asociada una Audiencia máxima.
_Avoid_: API key, auth token (a secas), contraseña

**Audiencia máxima**:
Audiencia más alta que un Token de consumidor permite declarar: un token `guest` solo obtiene respuestas de Fuentes `guest`; un token `teacher`, de ambas.
_Avoid_: nivel de acceso, scope, rol
