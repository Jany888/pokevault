import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { getOfficialCollectionLanguages } from '../api/client'
import { TCGDEX_LANGUAGES } from '../utils/tcgdexLanguages'
import { getPokedexCardLanguage, setPokedexCardLanguage } from '../utils/pokedexUrlState'

export function usePokedexLanguage() {
  const [params, setParams] = useSearchParams()
  const { data = [], isPending, isError, error, refetch } = useQuery({
    queryKey: ['checklists', 'collection-languages'], queryFn: getOfficialCollectionLanguages,
    refetchInterval: 30000,
  })
  const languages = TCGDEX_LANGUAGES.filter(item => data.includes(item.code))
  const cardLanguage = getPokedexCardLanguage(params, languages.map(item => item.code))
  useEffect(() => {
    if (cardLanguage && params.get('lang') !== cardLanguage) {
      setParams(current => setPokedexCardLanguage(current, cardLanguage), { replace: true })
    }
  }, [cardLanguage, params, setParams])
  return {
    cardLanguage, languages, languagesLoading: isPending, languagesError: isError,
    languagesFailure: error, retryLanguages: refetch,
    selectLanguage: language => setParams(current => setPokedexCardLanguage(current, language)),
  }
}
