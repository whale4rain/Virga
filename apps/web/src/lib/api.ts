import { createDeskClient } from '@virga/client'
import { chosenDesk } from '../desk/choice'

export { ApiError } from '@virga/client'

/** The Desk API of the server this page came from (it is served at `/virga/`). */
export const api = createDeskClient({ deskId: chosenDesk })
