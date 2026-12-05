---
status: accepted
date: 2026-12-05
---

# El Token de consumidor fija la Audiencia máxima

El RAG no autentica personas: quien pregunta es un **Consumidor** (el backend de Connectia, escrito por el alumnado en el topic 10) que decide, según su propio login, si pregunta como `guest` o como `teacher`. Con un único `AUTH_TOKEN`, cualquiera que lo tuviera —y el alumnado lo tiene en su `.env`— podía enviar `"audience": "teacher"` y leer Fuentes del profesorado. Por eso `AUTH_TOKEN` se sustituye por dos **Tokens de consumidor**, `GUEST_AUTH_TOKEN` y `TEACHER_AUTH_TOKEN`, cada uno con una **Audiencia máxima**; el Consumidor sigue declarando `audience` en el body, y si supera la máxima de su token el RAG responde `403 AUDIENCE_NOT_ALLOWED` en lugar de rebajarla. El alumnado solo recibe el token `guest`; el `teacher` lo custodia el profesorado.

## Considered Options

- **Confiar en la `audience` del body con un único token.** Descartada: el token protege frente a internet, pero no frente a quien desarrolla el Consumidor.
- **Rebajar en silencio a `guest`.** Descartada: oculta el error de configuración; un profesor recibiría respuestas de `guest` sin que nadie supiera por qué.
- **Ignorar el body y usar siempre la Audiencia del token.** Descartada: cambia el contrato y obliga a elegir token incluso para preguntas `guest`.
- **Un token por equipo de alumnos.** Descartada por ahora: permitiría revocar equipos por separado, pero es sobreingeniería para un curso; si hiciera falta, la configuración pasaría a una lista de tokens.

## Consequences

- Cambio incompatible de configuración (`feat!:`): `AUTH_TOKEN` desaparece; los tres secretos (`GUEST_AUTH_TOKEN`, `TEACHER_AUTH_TOKEN`, `ADMIN_AUTH_TOKEN`) deben ser distintos.
- `AUTH_DISABLED=true` sigue sin abrir ningún endpoint HTTP: toda pregunta necesita un Token de consumidor.
- El topic 10 de `connectia-teachers` enseña el mismo modelo: el backend identifica al profesorado con `X-Teacher-Code`, elige `RAG_GUEST_TOKEN` o `RAG_TEACHER_TOKEN`, y traduce un `403` del RAG a `502 AI_SERVICE_ERROR`.
- El RAG sigue sin verificar identidades: si el token `teacher` se filtra, hay que rotarlo; el `guest` no se ve afectado.
